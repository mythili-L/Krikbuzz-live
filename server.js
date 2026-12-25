'use strict';

require('dotenv').config();

const express = require('express');
const http = require('http');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { WebSocketServer, WebSocket } = require('ws');

// ======================================================
// 1. CONFIGURATION
// ======================================================

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  transports: ['websocket', 'polling'],
});

app.use(cors());
app.use(express.json({ limit: '100kb' }));

const PORT = process.env.PORT || 3000;
const JWT_SECRET =
  process.env.JWT_SECRET || 'krikbuzz-development-secret-change-this';

const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';

const DATA_DIR = path.join(__dirname, 'data');

const DATA_FILES = {
  users: path.join(DATA_DIR, 'users.json'),
  matches: path.join(DATA_DIR, 'matches.json'),
  balls: path.join(DATA_DIR, 'balls.json'),
  predictions: path.join(DATA_DIR, 'predictions.json'),
  chat: path.join(DATA_DIR, 'chat.json'),
};

fs.mkdirSync(DATA_DIR, { recursive: true });

const MAX_OVERS = 20;
const MAX_LEGAL_BALLS = MAX_OVERS * 6;
const MAX_WICKETS = 10;
const PHASE_DURATION = 10000;

let simulatorInterval = null;
const phaseTimers = new Map();
const matchLocks = new Set();

// ======================================================
// 2. JSON DATABASE
// ======================================================

function readJSON(file, fallback = []) {
  try {
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify(fallback, null, 2));
      return fallback;
    }

    const content = fs.readFileSync(file, 'utf8');

    if (!content.trim()) return fallback;

    const parsed = JSON.parse(content);

    return parsed;
  } catch (error) {
    console.error('Database read error:', file, error.message);
    return fallback;
  }
}

function writeJSON(file, data) {
  const tempFile = file + '.tmp';

  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2));
  fs.renameSync(tempFile, file);
}

let users = readJSON(DATA_FILES.users);
let matches = readJSON(DATA_FILES.matches);
let balls = readJSON(DATA_FILES.balls);
let predictions = readJSON(DATA_FILES.predictions);
let chats = readJSON(DATA_FILES.chat);

function saveUsers() {
  writeJSON(DATA_FILES.users, users);
}

function saveMatches() {
  writeJSON(DATA_FILES.matches, matches);
}

function saveBalls() {
  writeJSON(DATA_FILES.balls, balls);
}

function savePredictions() {
  writeJSON(DATA_FILES.predictions, predictions);
}

function saveChats() {
  writeJSON(DATA_FILES.chat, chats);
}

// ======================================================
// 3. DEMO USERS
// ======================================================

async function ensureDemoUser(name, email, password, role) {
  const normalizedEmail = email.toLowerCase();

  let user = users.find((item) => item.email.toLowerCase() === normalizedEmail);

  const hashedPassword = await bcrypt.hash(password, 12);

  if (!user) {
    user = {
      id: crypto.randomUUID(),
      name,
      email: normalizedEmail,
      password: hashedPassword,
      role,
      createdAt: new Date().toISOString(),
    };

    users.push(user);
  } else {
    // Keep demo credentials synchronized with the project brief.
    user.name = name;
    user.password = hashedPassword;
    user.role = role;
  }

  saveUsers();
}

async function initializeDemoUsers() {
  await ensureDemoUser(
    'Krikbuzz Admin',
    'admin@krikbuzz.com',
    'Admin@2026',
    'admin'
  );

  await ensureDemoUser('Demo Fan', 'fan@krikbuzz.com', 'Fan@2026', 'fan');

  console.log('Demo Admin and Fan accounts initialized.');
}
async function initializeProductionAdmin() {
  const name = process.env.ADMIN_NAME;
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;

  if (!name || !email || !password) {
    throw new Error('Production Admin credentials are missing.');
  }

  const existing = users.find(
    (user) => user.email.toLowerCase() === email.toLowerCase()
  );

  if (existing && existing.role !== 'admin') {
    throw new Error('Admin email already belongs to a non-admin account.');
  }

  await ensureDemoUser(name, email, password, 'admin');

  console.log('Production Admin account initialized.');
}

// ======================================================
// 4. MATCH INITIALIZATION
// ======================================================

function initializeMatch() {
  let match = matches.find((item) => item.id === 'demo');

  if (!match) {
    match = {
      id: 'demo',
      title: 'India vs Australia',
      team1: 'India',
      team2: 'Australia',
      battingTeam: 'India',
      bowlingTeam: 'Australia',
      innings: 1,
      status: 'LIVE',
      matchStatus: 'live',
      totalRuns: 0,
      wickets: 0,
      legalBalls: 0,
      seq: 0,
      target: null,
      phaseEndsAt: null,
      createdAt: new Date().toISOString(),
    };

    matches.push(match);
    saveMatches();
  }

  return match;
}

// ======================================================
// 5. AUTHENTICATION
// ======================================================

function createToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
    },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

function authenticate(req, res, next) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Authentication required',
    });
  }

  try {
    const token = header.split(' ')[1];
    const decoded = jwt.verify(token, JWT_SECRET);

    const user = users.find((item) => item.id === decoded.id);

    if (!user) {
      return res.status(401).json({
        error: 'User account not found',
      });
    }

    req.user = {
      id: user.id,
      email: user.email,
      role: user.role,
    };

    next();
  } catch (error) {
    return res.status(401).json({
      error: 'Invalid or expired token',
    });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({
      error: 'Admin access required',
    });
  }

  next();
}

// ======================================================
// 6. HEALTH API
// ======================================================

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    application: 'Krikbuzz Live',
    timestamp: new Date().toISOString(),
  });
});

// ======================================================
// 7. SIGNUP API
// ======================================================

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        error: 'Name, email and password are required',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({
        error: 'Invalid email address',
      });
    }

    if (String(password).length < 8) {
      return res.status(400).json({
        error: 'Password must contain at least 8 characters',
      });
    }

    if (users.some((user) => user.email === normalizedEmail)) {
      return res.status(409).json({
        error: 'Email already registered',
      });
    }

    const user = {
      id: crypto.randomUUID(),
      name: String(name).trim().slice(0, 60),
      email: normalizedEmail,
      password: await bcrypt.hash(password, 12),
      role: 'fan',
      createdAt: new Date().toISOString(),
    };

    users.push(user);
    saveUsers();

    const token = createToken(user);

    res.status(201).json({
      token,
      user: publicUser(user),
    });
  } catch (error) {
    console.error('Signup error:', error);

    res.status(500).json({
      error: 'Signup failed',
    });
  }
});

// ======================================================
// 8. NORMAL LOGIN API
// ======================================================

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        error: 'Email and password are required',
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    const user = users.find((item) => item.email === normalizedEmail);

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({
        error: 'Invalid email or password',
      });
    }

    const token = createToken(user);

    res.json({
      token,
      user: publicUser(user),
    });
  } catch (error) {
    console.error('Login error:', error);

    res.status(500).json({
      error: 'Login failed',
    });
  }
});

// ======================================================
// 9. ONE-CLICK DEMO LOGIN API
// ======================================================

// ======================================================
// ADMIN - USER MANAGEMENT API
// ======================================================

app.get('/api/admin/users', authenticate, requireAdmin, (req, res) => {
  const adminUsers = users.map((user) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
  }));

  res.json({
    totalUsers: adminUsers.length,
    users: adminUsers,
  });
});

app.get('/api/auth/demo', (req, res) => {
  const role = String(req.query.role || '').toLowerCase();

  if (!['admin', 'fan'].includes(role)) {
    return res.status(400).json({
      error: 'Invalid demo role',
    });
  }

  const email = role === 'admin' ? 'admin@krikbuzz.com' : 'fan@krikbuzz.com';

  const user = users.find((item) => item.email === email && item.role === role);

  if (!user) {
    return res.status(500).json({
      error: 'Demo account is not initialized',
    });
  }

  const token = createToken(user);

  res.json({
    token,
    user: publicUser(user),
  });
});
// ADMIN - CHAT MODERATION APIs

// Get recent chat messages
app.get('/api/admin/chat', authenticate, requireAdmin, (req, res) => {
  const messages = chats
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 200);

  res.json({
    totalMessages: messages.length,
    messages,
  });
});

// Delete a chat message
app.delete(
  '/api/admin/chat/:messageId',
  authenticate,
  requireAdmin,
  (req, res) => {
    const messageId = req.params.messageId;

    const index = chats.findIndex((message) => message.id === messageId);

    if (index === -1) {
      return res.status(404).json({
        error: 'Chat message not found',
      });
    }

    const deletedMessage = chats[index];

    chats.splice(index, 1);

    saveChats();

    io.to(deletedMessage.matchId).emit('chat_deleted', {
      messageId,
    });

    res.json({
      success: true,
      message: 'Chat message deleted successfully',
      messageId,
    });
  }
);

// ======================================================
// 10. MATCH AND SCOREBOARD HELPERS
// ======================================================

function getMatch(matchId) {
  return matches.find((item) => item.id === matchId);
}

function getOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function getRunRate(match) {
  if (match.legalBalls === 0) return '0.00';

  return (match.totalRuns / (match.legalBalls / 6)).toFixed(2);
}

function getScoreboard(match) {
  return {
    matchId: match.id,
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    innings: match.innings,
    runs: match.totalRuns,
    wickets: match.wickets,
    overs: getOvers(match.legalBalls),
    legalBalls: match.legalBalls,
    runRate: getRunRate(match),
    status: match.status,
    matchStatus: match.matchStatus,
    target: match.target,
    seq: match.seq,
  };
}

function broadcastScoreboard(match) {
  io.to(match.id).emit('scoreboard', {
    type: 'scoreboard',
    scoreboard: getScoreboard(match),
  });
}

// ======================================================
// 11. MATCH LIST API
// ======================================================

app.get('/api/matches', (req, res) => {
  res.json({
    matches: matches.map((match) => ({
      ...getScoreboard(match),
      id: match.id,
      title: match.title,
      team1: match.team1,
      team2: match.team2,
    })),
  });
});

// ======================================================
// 12. BALL HISTORY API
// ======================================================

app.get('/api/matches/:id/balls', (req, res) => {
  const match = getMatch(req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const since = Number(req.query.since || 0);

  if (!Number.isSafeInteger(since) || since < 0) {
    return res.status(400).json({
      error: 'Invalid sequence number',
    });
  }

  const matchBalls = balls
    .filter((ball) => ball.matchId === match.id && ball.seq > since)
    .sort((a, b) => a.seq - b.seq);

  res.json({
    balls: matchBalls,
  });
});

// ======================================================
// 13. AI COMMENTARY
// ======================================================

function createFallbackCommentary(ball) {
  if (ball.wicket) {
    return 'OUT! A wicket falls. The batting side loses a player.';
  }

  if (ball.runs === 6) {
    return 'SIX! Maximum runs from that delivery!';
  }

  if (ball.runs === 4) {
    return 'FOUR! Beautiful boundary!';
  }

  if (ball.runs === 0) {
    return 'Dot ball! No runs from that delivery.';
  }

  return `${ball.runs} run${ball.runs > 1 ? 's' : ''} taken.`;
}

async function generateCommentary(ball) {
  const fallback = createFallbackCommentary(ball);

  if (!GROQ_API_KEY) return fallback;

  try {
    const response = await fetch(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          temperature: 0.4,
          max_tokens: 60,
          messages: [
            {
              role: 'system',
              content:
                'You are a cricket commentator. Write one short ' +
                'commentary line using only the supplied ball data. ' +
                'Do not invent player names or match statistics.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                runs: ball.runs,
                wicket: ball.wicket,
                over: ball.over,
                ball: ball.ball,
                batter: ball.batter,
                bowler: ball.bowler,
              }),
            },
          ],
        }),
        signal: AbortSignal.timeout(4000),
      }
    );

    if (!response.ok) {
      throw new Error(`Groq HTTP ${response.status}`);
    }

    const data = await response.json();

    return data.choices?.[0]?.message?.content?.trim() || fallback;
  } catch (error) {
    console.error('AI commentary fallback:', error.message);
    return fallback;
  }
}

// ======================================================
// 14. PREDICTION SCORING
// ======================================================

const BUCKETS = ['0-5', '6-10', '11-15', '16-20', '21+'];

function getBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  if (runs <= 15) return '11-15';
  if (runs <= 20) return '16-20';

  return '21+';
}

function scoreCompletedOver(matchId, innings, overNumber) {
  const overBalls = balls.filter(
    (ball) =>
      ball.matchId === matchId &&
      ball.innings === innings &&
      ball.over === overNumber
  );

  if (!overBalls.some((ball) => ball.legal)) return;

  const actualRuns = overBalls.reduce(
    (sum, ball) => sum + ball.runs + ball.extras,
    0
  );

  const actualBucket = getBucket(actualRuns);

  const relevantPredictions = predictions.filter(
    (item) =>
      item.matchId === matchId &&
      item.innings === innings &&
      item.over === overNumber &&
      item.status === 'locked'
  );

  for (const prediction of relevantPredictions) {
    const predictedIndex = BUCKETS.indexOf(prediction.bucket);
    const actualIndex = BUCKETS.indexOf(actualBucket);

    const distance = Math.abs(predictedIndex - actualIndex);

    prediction.points = distance === 0 ? 10 : distance === 1 ? 3 : 0;

    prediction.actualRuns = actualRuns;
    prediction.actualBucket = actualBucket;
    prediction.status = 'scored';
    prediction.scoredAt = new Date().toISOString();
  }

  savePredictions();
}

// ======================================================
// 15. PREDICTION API
// ======================================================

app.post('/api/matches/:id/predictions', authenticate, (req, res) => {
  const match = getMatch(req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const { innings, over, bucket } = req.body;

  if (
    !Number.isInteger(innings) ||
    !Number.isInteger(over) ||
    !BUCKETS.includes(bucket)
  ) {
    return res.status(400).json({
      error: 'Invalid prediction data',
    });
  }

  if (match.matchStatus !== 'live') {
    return res.status(409).json({
      error: 'Predictions are currently closed',
    });
  }

  if (innings !== match.innings) {
    return res.status(400).json({
      error: 'Invalid innings',
    });
  }

  const nextOver = Math.floor(match.legalBalls / 6) + 1;

  if (over !== nextOver || over > MAX_OVERS) {
    return res.status(409).json({
      error: 'Predictions are only allowed for the next over',
    });
  }

  const existing = predictions.find(
    (item) =>
      item.matchId === match.id &&
      item.userId === req.user.id &&
      item.innings === innings &&
      item.over === over
  );

  if (existing) {
    return res.status(409).json({
      error: 'You have already predicted this over',
    });
  }

  const prediction = {
    id: crypto.randomUUID(),
    matchId: match.id,
    userId: req.user.id,
    innings,
    over,
    bucket,
    points: 0,
    status: 'locked',
    createdAt: new Date().toISOString(),
  };

  predictions.push(prediction);
  savePredictions();

  res.status(201).json({
    message: 'Prediction submitted successfully',
    prediction,
  });
});

// ======================================================
// 16. LEADERBOARD API
// ======================================================

app.get('/api/matches/:id/leaderboard', authenticate, (req, res) => {
  const match = getMatch(req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const totals = {};

  predictions
    .filter((item) => item.matchId === match.id)
    .forEach((item) => {
      totals[item.userId] = (totals[item.userId] || 0) + (item.points || 0);
    });

  const leaderboard = Object.entries(totals)
    .map(([userId, points]) => {
      const user = users.find((item) => item.id === userId);

      return {
        userId,
        name: user ? user.name : 'Unknown Fan',
        points,
      };
    })
    .sort((a, b) => b.points - a.points)
    .map((entry, index) => ({
      rank: index + 1,
      ...entry,
    }));

  const yourRank = leaderboard.find((entry) => entry.userId === req.user.id);

  res.json({
    leaderboard,
    yourRank: yourRank || null,
  });
});

// ======================================================
// 17. CHAT MODERATION
// ======================================================

const blockedWords = ['kill yourself', 'racial slur', 'death threat'];

async function moderateMessage(message) {
  const lower = message.toLowerCase();

  if (blockedWords.some((word) => lower.includes(word))) {
    return false;
  }

  if (!GROQ_API_KEY) return true;

  try {
    const response = await fetch(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${GROQ_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          temperature: 0,
          max_tokens: 10,
          messages: [
            {
              role: 'system',
              content:
                'Moderate a cricket fan chat message. Reject threats, ' +
                'targeted harassment, hate speech and severe abuse. ' +
                'Reply exactly ALLOW or BLOCK.',
            },
            {
              role: 'user',
              content: message,
            },
          ],
        }),
        signal: AbortSignal.timeout(3000),
      }
    );

    if (!response.ok) {
      throw new Error('Moderation service unavailable');
    }

    const data = await response.json();

    const result = data.choices?.[0]?.message?.content?.trim().toUpperCase();

    return result === 'ALLOW';
  } catch (error) {
    console.error('Moderation error:', error.message);
    return false;
  }
}

// ======================================================
// 18. CHAT RATE LIMIT
// ======================================================

const chatRateLimits = new Map();

function checkChatRateLimit(userId) {
  const now = Date.now();

  const previous = chatRateLimits.get(userId) || [];

  const recent = previous.filter((timestamp) => now - timestamp < 10000);

  if (recent.length >= 5) {
    chatRateLimits.set(userId, recent);
    return false;
  }

  recent.push(now);
  chatRateLimits.set(userId, recent);

  return true;
}

// ======================================================
// 19. CHAT API
// ======================================================

app.post('/api/matches/:id/chat', authenticate, async (req, res) => {
  const match = getMatch(req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const message = String(req.body.text || '').trim();

  if (!message || message.length > 500) {
    return res.status(400).json({
      error: 'Message must contain 1-500 characters',
    });
  }

  if (!checkChatRateLimit(req.user.id)) {
    return res.status(429).json({
      error: 'Maximum 5 messages allowed every 10 seconds',
    });
  }

  const allowed = await moderateMessage(message);

  if (!allowed) {
    return res.status(422).json({
      error: 'Message blocked by AI moderation',
    });
  }

  const user = users.find((item) => item.id === req.user.id);

  const chatMessage = {
    id: crypto.randomUUID(),
    matchId: match.id,
    userId: req.user.id,
    name: user.name,
    text: message,
    createdAt: new Date().toISOString(),
  };

  chats.push(chatMessage);
  saveChats();

  io.to(match.id).emit('chat', chatMessage);

  res.status(201).json({
    message: chatMessage,
  });
});

// ======================================================
// 20. CHAT HISTORY API
// ======================================================

app.get('/api/matches/:id/chat', authenticate, (req, res) => {
  const match = getMatch(req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const history = chats.filter((item) => item.matchId === match.id).slice(-100);

  res.json({
    messages: history,
  });
});

// ======================================================
// 21. ASK THE MATCH
// ======================================================

function calculatePlayerStats(matchId, innings) {
  const matchBalls = balls.filter(
    (ball) => ball.matchId === matchId && ball.innings === innings
  );

  const stats = {};

  for (const ball of matchBalls) {
    const batter = ball.batter;

    if (!batter) continue;

    if (!stats[batter]) {
      stats[batter] = {
        name: batter,
        runs: 0,
        balls: 0,
      };
    }

    stats[batter].runs += ball.batterRuns || 0;

    if (ball.legal && !ball.bye && !ball.legBye) {
      stats[batter].balls++;
    }
  }

  return Object.values(stats);
}

function calculateBowlerStats(matchId, innings) {
  const matchBalls = balls.filter(
    (ball) => ball.matchId === matchId && ball.innings === innings
  );

  const stats = {};

  for (const ball of matchBalls) {
    const bowler = ball.bowler;

    if (!bowler) continue;

    if (!stats[bowler]) {
      stats[bowler] = {
        name: bowler,
        wickets: 0,
      };
    }

    if (ball.wicket && ball.wicketType !== 'run out') {
      stats[bowler].wickets++;
    }
  }

  return Object.values(stats);
}

function answerMatchQuestion(match, question) {
  const q = question.toLowerCase();

  const batters = calculatePlayerStats(match.id, match.innings);

  const bowlers = calculateBowlerStats(match.id, match.innings);

  if (
    q.includes('top scorer') ||
    q.includes('most runs') ||
    q.includes('highest scorer')
  ) {
    if (!batters.length) {
      return 'No batter statistics are available yet.';
    }

    const top = [...batters].sort((a, b) => b.runs - a.runs)[0];

    return `${top.name} is the top scorer with ${top.runs} runs.`;
  }

  if (
    q.includes('most wickets') ||
    q.includes('top bowler') ||
    q.includes('most wicket')
  ) {
    if (!bowlers.length) {
      return 'No bowler statistics are available yet.';
    }

    const top = [...bowlers].sort((a, b) => b.wickets - a.wickets)[0];

    return `${top.name} has taken ${top.wickets} wickets.`;
  }

  if (
    q.includes('score') ||
    q.includes('runs') ||
    q.includes('overs') ||
    q.includes('run rate')
  ) {
    const score = getScoreboard(match);

    return (
      `${score.battingTeam} are ${score.runs}/${score.wickets} ` +
      `in ${score.overs} overs. Current run rate: ${score.runRate}.`
    );
  }

  return (
    "I don't have enough verified match data to answer that question. " +
    "I won't guess or invent match statistics."
  );
}

app.post('/api/matches/:id/ask', authenticate, (req, res) => {
  const match = getMatch(req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const question = String(req.body.question || '').trim();

  if (!question || question.length > 300) {
    return res.status(400).json({
      error: 'Question must contain 1-300 characters',
    });
  }

  res.json({
    answer: answerMatchQuestion(match, question),
  });
});

// ======================================================
// 22. T20 SIMULATOR - PLAYER DATA
// ======================================================

const batters = [
  'Rohit Sharma',
  'Virat Kohli',
  'Shubman Gill',
  'KL Rahul',
  'Suryakumar Yadav',
  'Hardik Pandya',
  'Ravindra Jadeja',
  'Rishabh Pant',
  'Axar Patel',
  'Jasprit Bumrah',
  'Mohammed Siraj',
];

const bowlers = [
  'Mitchell Starc',
  'Pat Cummins',
  'Josh Hazlewood',
  'Adam Zampa',
  'Glenn Maxwell',
];

// ======================================================
// 23. RANDOM BALL OUTCOME
// ======================================================

function createSimulatedBall(match) {
  // Weighted outcomes. Average is approximately 8.9 runs
  // per six legal deliveries, but individual overs vary.
  const outcomes = [
    { runs: 0, weight: 20 },
    { runs: 1, weight: 30 },
    { runs: 2, weight: 15 },
    { runs: 3, weight: 3 },
    { runs: 4, weight: 22 },
    { runs: 6, weight: 10 },
  ];

  const random = Math.random() * 100;

  let cumulative = 0;
  let runs = 0;

  for (const outcome of outcomes) {
    cumulative += outcome.weight;

    if (random < cumulative) {
      runs = outcome.runs;
      break;
    }
  }

  const wicket = match.wickets < MAX_WICKETS && Math.random() < 0.045;

  const batterIndex = Math.min(match.wickets, batters.length - 1);

  const bowlerIndex = Math.floor(match.legalBalls / 6) % bowlers.length;

  return {
    runs: wicket ? 0 : runs,
    batterRuns: wicket ? 0 : runs,
    extras: 0,
    legal: true,
    wicket,
    wicketType: wicket ? 'bowled' : null,
    batter: batters[batterIndex],
    bowler: bowlers[bowlerIndex],
    bye: false,
    legBye: false,
  };
}

// ======================================================
// 24. INNINGS HELPERS
// ======================================================

function clearPhaseTimer(matchId) {
  const timer = phaseTimers.get(matchId);

  if (timer) {
    clearTimeout(timer);
    phaseTimers.delete(matchId);
  }
}

function resetInnings(match, innings) {
  match.innings = innings;
  match.totalRuns = 0;
  match.wickets = 0;
  match.legalBalls = 0;
  match.status = 'LIVE';
  match.matchStatus = 'live';
  match.phaseEndsAt = null;
}

function finishInnings(match) {
  if (match.matchStatus !== 'live') return;

  if (match.legalBalls > 0 && match.legalBalls % 6 !== 0) {
    scoreCompletedOver(
      match.id,
      match.innings,
      Math.floor(match.legalBalls / 6) + 1
    );
  }

  if (match.innings === 1) {
    match.target = match.totalRuns + 1;

    match.battingTeam = match.team2;
    match.bowlingTeam = match.team1;

    match.matchStatus = 'innings break';
    match.status = 'INNINGS_BREAK';
    match.phaseEndsAt = Date.now() + PHASE_DURATION;

    saveMatches();

    io.to(match.id).emit('innings_break', {
      scoreboard: getScoreboard(match),
      target: match.target,
      message: 'Innings Break',
    });

    broadcastScoreboard(match);

    clearPhaseTimer(match.id);

    phaseTimers.set(
      match.id,
      setTimeout(() => {
        startSecondInnings(match);
      }, PHASE_DURATION)
    );
  } else {
    finishMatch(match);
  }
}

// ======================================================
// 25. START SECOND INNINGS
// ======================================================

function startSecondInnings(match) {
  if (match.matchStatus !== 'innings break') return;

  resetInnings(match, 2);

  match.battingTeam = match.team2;
  match.bowlingTeam = match.team1;

  saveMatches();

  io.to(match.id).emit('innings_started', {
    scoreboard: getScoreboard(match),
    target: match.target,
    message: 'Second innings started',
  });

  broadcastScoreboard(match);

  clearPhaseTimer(match.id);

  simulateBall(match.id);
}
// ======================================================
// 26. FINISH MATCH
// ======================================================

function finishMatch(match) {
  if (match.matchStatus === 'ended') return;

  if (match.legalBalls > 0 && match.legalBalls % 6 !== 0) {
    scoreCompletedOver(
      match.id,
      match.innings,
      Math.floor(match.legalBalls / 6) + 1
    );
  }

  match.matchStatus = 'ended';
  match.status = 'ENDED';
  match.phaseEndsAt = Date.now() + PHASE_DURATION;

  let result;

  const firstInnings = balls
    .filter((ball) => ball.matchId === match.id && ball.innings === 1)
    .reduce((sum, ball) => sum + ball.runs + ball.extras, 0);

  const secondInnings = match.totalRuns;

  if (secondInnings > firstInnings) {
    result = `${match.team2} won`;
  } else if (secondInnings < firstInnings) {
    result = `${match.team1} won`;
  } else {
    result = 'Match tied';
  }

  saveMatches();

  io.to(match.id).emit('match_ended', {
    result,
    scoreboard: getScoreboard(match),
    message: `Match Ended - ${result}`,
  });

  broadcastScoreboard(match);

  clearPhaseTimer(match.id);

  phaseTimers.set(
    match.id,
    setTimeout(() => {
      restartFullMatch(match);
    }, PHASE_DURATION)
  );
}

function restartFullMatch(match) {
  clearPhaseTimer(match.id);

  match.innings = 1;
  match.battingTeam = match.team1;
  match.bowlingTeam = match.team2;

  match.totalRuns = 0;
  match.wickets = 0;
  match.legalBalls = 0;

  // Do not reset sequence number.
  match.matchStatus = 'live';
  match.status = 'LIVE';
  match.target = null;
  match.phaseEndsAt = null;

  saveMatches();

  io.to(match.id).emit('match_restarted', {
    scoreboard: getScoreboard(match),
    message: 'New T20 match started',
  });

  broadcastScoreboard(match);

  simulateBall(match.id);
}

// ======================================================
// 27. NORMALIZE MATCH STATE AT STARTUP
// ======================================================

function normalizeDemoMatch(match) {
  match.innings = Number(match.innings) === 2 ? 2 : 1;

  match.seq = Number.isSafeInteger(match.seq) ? Math.max(0, match.seq) : 0;

  match.totalRuns = Number(match.totalRuns) || 0;
  match.wickets = Number(match.wickets) || 0;
  match.legalBalls = Number(match.legalBalls) || 0;

  if (match.legalBalls > MAX_LEGAL_BALLS) {
    match.legalBalls = 0;
    match.totalRuns = 0;
    match.wickets = 0;
  }

  if (match.wickets > MAX_WICKETS) {
    match.wickets = MAX_WICKETS;
  }

  if (
    match.matchStatus === 'innings break' ||
    match.status === 'INNINGS_BREAK'
  ) {
    match.matchStatus = 'innings break';
    match.status = 'INNINGS_BREAK';

    if (!match.phaseEndsAt) {
      match.phaseEndsAt = Date.now() + PHASE_DURATION;
    }

    return;
  }

  if (match.matchStatus === 'ended' || match.status === 'ENDED') {
    match.matchStatus = 'ended';
    match.status = 'ENDED';

    if (!match.phaseEndsAt) {
      match.phaseEndsAt = Date.now() + PHASE_DURATION;
    }

    return;
  }

  if (match.legalBalls >= MAX_LEGAL_BALLS || match.wickets >= MAX_WICKETS) {
    finishInnings(match);
    return;
  }

  match.matchStatus = 'live';
  match.status = 'LIVE';
}

// ======================================================
// 28. CREATE AND BROADCAST A BALL
// ======================================================

async function simulateBall(matchId = 'demo') {
  if (matchLocks.has(matchId)) return null;

  matchLocks.add(matchId);

  try {
    const match = getMatch(matchId);

    if (!match || match.matchStatus !== 'live') {
      return null;
    }

    if (match.legalBalls >= MAX_LEGAL_BALLS || match.wickets >= MAX_WICKETS) {
      finishInnings(match);
      return null;
    }

    const currentOver = Math.floor(match.legalBalls / 6) + 1;
    const ballNumber = (match.legalBalls % 6) + 1;

    const delivery = createSimulatedBall(match);

    const ball = {
      id: crypto.randomUUID(),
      matchId,
      seq: match.seq + 1,
      innings: match.innings,
      over: currentOver,
      ball: ballNumber,
      runs: delivery.runs,
      batterRuns: delivery.batterRuns,
      extras: delivery.extras,
      legal: delivery.legal,
      wicket: delivery.wicket,
      wicketType: delivery.wicketType,
      batter: delivery.batter,
      bowler: delivery.bowler,
      bye: delivery.bye,
      legBye: delivery.legBye,
      createdAt: new Date().toISOString(),
      commentary: null,
    };

    match.totalRuns += ball.runs + ball.extras;

    if (ball.wicket) {
      match.wickets++;
    }

    if (ball.legal) {
      match.legalBalls++;
    }

    match.seq = ball.seq;

    balls.push(ball);

    saveBalls();
    saveMatches();

    broadcastBall(matchId, {
      type: 'ball',
      seq: ball.seq,
      ball,
    });

    generateCommentary(ball).then((commentary) => {
      ball.commentary = commentary;
      saveBalls();

      io.to(matchId).emit('commentary', {
        seq: ball.seq,
        commentary,
      });
    });

    if (match.legalBalls > 0 && match.legalBalls % 6 === 0) {
      scoreCompletedOver(matchId, match.innings, currentOver);
    }

    broadcastScoreboard(match);

    // Check innings end after broadcasting the final ball.
    if (match.wickets >= MAX_WICKETS || match.legalBalls >= MAX_LEGAL_BALLS) {
      finishInnings(match);
    }

    // Second innings ends as soon as the target is reached.
    if (
      match.innings === 2 &&
      match.matchStatus === 'live' &&
      match.totalRuns >= match.target
    ) {
      finishMatch(match);
    }

    return ball;
  } finally {
    matchLocks.delete(matchId);
  }
}

// ======================================================
// 29. SOCKET.IO + OFFICIAL RAW WEBSOCKET /ws
// ======================================================

// Keep Socket.IO for the existing browser dashboard, and expose
// the competition's standard WebSocket endpoint at /ws.
// Connect: ws(s)://HOST/ws?matchId=demo&since=0
// JSON messages: connected, ball, replay_complete, error.
// A ball message contains the complete persisted ball object.

const matchClients = new Map();
const rawWsClients = new Map();
const rawWebSocketServer = new WebSocketServer({ noServer: true });

function sendRawWs(client, payload) {
  if (!client.socket || client.socket.readyState !== WebSocket.OPEN)
    return false;
  try {
    client.socket.send(JSON.stringify(payload));
    return true;
  } catch (error) {
    console.error('Raw WebSocket send failed:', error.message);
    return false;
  }
}

function addRawWsClient(matchId, client) {
  if (!rawWsClients.has(matchId)) rawWsClients.set(matchId, new Set());
  rawWsClients.get(matchId).add(client);
}

function removeRawWsClient(matchId, client) {
  const clients = rawWsClients.get(matchId);
  if (!clients) return;
  clients.delete(client);
  if (clients.size === 0) rawWsClients.delete(matchId);
}

function broadcastBall(matchId, event) {
  // Existing Socket.IO clients receive the sequence notification.
  const socketIoClients = matchClients.get(matchId);
  if (socketIoClients) {
    for (const client of socketIoClients) {
      if (client.replaying) client.buffer.push(event);
      else client.socket.emit('ball', event);
    }
  }

  // Raw WebSocket clients receive the full ball data.
  const rawClients = rawWsClients.get(matchId);
  if (rawClients) {
    for (const client of rawClients) {
      if (client.replaying) {
        client.buffer.push(event.ball);
      } else if (event.ball && event.ball.seq > client.lastSentSeq) {
        if (sendRawWs(client, { type: 'ball', ball: event.ball })) {
          client.lastSentSeq = event.ball.seq;
        }
      }
    }
  }
}

// Handle only /ws upgrades; leave /socket.io upgrades to Socket.IO.
server.on('upgrade', (request, socket, head) => {
  let pathname;
  try {
    pathname = new URL(
      request.url,
      `http://${request.headers.host || 'localhost'}`
    ).pathname;
  } catch {
    socket.destroy();
    return;
  }
  if (pathname !== '/ws') return;
  rawWebSocketServer.handleUpgrade(request, socket, head, (ws) => {
    rawWebSocketServer.emit('connection', ws, request);
  });
});

rawWebSocketServer.on('connection', (ws, request) => {
  let url;
  try {
    url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  } catch {
    ws.close(1008, 'Invalid request URL');
    return;
  }

  const matchId = String(url.searchParams.get('matchId') || '');
  const since = Number(url.searchParams.get('since') || 0);
  if (!matchId || !Number.isSafeInteger(since) || since < 0) {
    sendRawWs(
      { socket: ws },
      {
        type: 'error',
        error: 'matchId and a valid non-negative since value are required',
      }
    );
    ws.close(1008, 'Invalid matchId or since');
    return;
  }

  const match = getMatch(matchId);
  if (!match) {
    sendRawWs({ socket: ws }, { type: 'error', error: 'Match not found' });
    ws.close(1008, 'Match not found');
    return;
  }

  const client = {
    socket: ws,
    replaying: true,
    buffer: [],
    lastSentSeq: since,
  };

  // Register first, then capture a high-water sequence. New balls are
  // buffered until replay has sent all persisted events up to that point.
  addRawWsClient(matchId, client);
  const highWaterSeq = match.seq;
  const replayBalls = balls
    .filter(
      (ball) =>
        ball.matchId === matchId && ball.seq > since && ball.seq <= highWaterSeq
    )
    .sort((a, b) => a.seq - b.seq);

  sendRawWs(client, {
    type: 'connected',
    matchId,
    since,
    latestSeq: highWaterSeq,
  });

  for (const ball of replayBalls) {
    if (ball.seq <= client.lastSentSeq) continue;
    if (!sendRawWs(client, { type: 'ball', ball })) break;
    client.lastSentSeq = ball.seq;
  }

  // Flush buffered live events in order, without replay duplicates.
  client.buffer.sort((a, b) => a.seq - b.seq);
  for (const ball of client.buffer) {
    if (
      !ball ||
      !Number.isSafeInteger(ball.seq) ||
      ball.seq <= client.lastSentSeq
    )
      continue;
    if (!sendRawWs(client, { type: 'ball', ball })) break;
    client.lastSentSeq = ball.seq;
  }
  client.buffer = [];
  client.replaying = false;

  sendRawWs(client, {
    type: 'replay_complete',
    missed: replayBalls.length,
    latestSeq: client.lastSentSeq,
  });

  ws.on('close', () => removeRawWsClient(matchId, client));
  ws.on('error', (error) => {
    console.error('Raw WebSocket client error:', error.message);
    removeRawWsClient(matchId, client);
  });
});
// Existing Socket.IO connection/replay support for public/app.js.
io.on('connection', (socket) => {
  const matchId = String(socket.handshake.query.matchId || 'demo');

  const since = Number(socket.handshake.query.since || 0);

  if (!Number.isSafeInteger(since) || since < 0) {
    socket.disconnect(true);
    return;
  }

  const match = getMatch(matchId);

  if (!match) {
    socket.emit('error_message', {
      error: 'Match not found',
    });

    socket.disconnect(true);
    return;
  }

  const client = {
    socket,
    replaying: true,
    buffer: [],
  };

  if (!matchClients.has(matchId)) {
    matchClients.set(matchId, new Set());
  }

  matchClients.get(matchId).add(client);

  socket.join(matchId);

  socket.emit('connection_status', {
    status: 'connected',
  });

  const missedBalls = balls
    .filter((ball) => ball.matchId === matchId && ball.seq > since)
    .sort((a, b) => a.seq - b.seq);

  const missedCount = missedBalls.length;

  for (const ball of missedBalls) {
    socket.emit('ball', {
      type: 'ball',
      seq: ball.seq,
    });
  }

  const replayedSequences = new Set(missedBalls.map((ball) => ball.seq));

  client.buffer
    .sort((a, b) => a.seq - b.seq)
    .forEach((event) => {
      if (event.seq > since && !replayedSequences.has(event.seq)) {
        socket.emit('ball', event);
      }
    });

  client.buffer = [];
  client.replaying = false;

  socket.emit('replay_complete', {
    missed: missedCount,
    latestSeq: match.seq,
  });

  socket.on('disconnect', () => {
    const clients = matchClients.get(matchId);

    if (clients) {
      clients.delete(client);

      if (clients.size === 0) {
        matchClients.delete(matchId);
      }
    }
  });
});

// ======================================================
// 28. ADMIN SIMULATE API
// ======================================================

app.post(
  '/api/matches/:id/simulate',
  authenticate,
  requireAdmin,
  async (req, res) => {
    const match = getMatch(req.params.id);

    if (!match) {
      return res.status(404).json({
        error: 'Match not found',
      });
    }

    const ball = await simulateBall(match.id);

    if (!ball) {
      return res.status(409).json({
        error: 'Could not simulate ball',
      });
    }

    res.json({
      message: 'Ball simulated successfully',
      ball,
    });
  }
);

// ======================================================
// ADMIN - CHAT MODERATION APIs
// ======================================================

// GET ALL CHAT MESSAGES
app.get('/api/admin/chat', authenticate, requireAdmin, (req, res) => {
  const messages = chats
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 200);

  res.json({
    totalMessages: messages.length,
    messages,
  });
});

// DELETE A CHAT MESSAGE
app.delete(
  '/api/admin/chat/:messageId',
  authenticate,
  requireAdmin,
  (req, res) => {
    const messageId = req.params.messageId;

    const index = chats.findIndex((message) => message.id === messageId);

    if (index === -1) {
      return res.status(404).json({
        error: 'Chat message not found',
      });
    }

    const deletedMessage = chats[index];

    chats.splice(index, 1);

    saveChats();

    io.to(deletedMessage.matchId).emit('chat_deleted', {
      messageId,
    });

    res.json({
      success: true,
      message: 'Chat message deleted successfully',
      messageId,
    });
  }
);

// ======================================================
// 29. STATIC FRONTEND
// ======================================================

// API routes are registered before static frontend handling.
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Unknown API routes must return JSON, not an HTML page.
app.use('/api', (req, res) => {
  res.status(404).json({
    error: 'API endpoint not found',
    path: req.originalUrl,
  });
});

// ======================================================
// 30. ERROR HANDLER
// ======================================================

app.use((err, req, res, next) => {
  console.error('Server error:', err);

  if (res.headersSent) {
    return next(err);
  }

  res.status(500).json({
    error: 'Internal server error',
  });
});

// ======================================================
// 31. START AUTOMATIC SIMULATOR
// ======================================================

function startSimulator() {
  if (simulatorInterval) return;

  const match = getMatch('demo');

  if (!match) return;

  console.log('T20 simulator started.');

  if (match.matchStatus === 'innings break') {
    const remaining = Math.max(0, match.phaseEndsAt - Date.now());

    phaseTimers.set(
      match.id,
      setTimeout(() => {
        startSecondInnings(match);
      }, remaining)
    );
  } else if (match.matchStatus === 'ended') {
    const remaining = Math.max(0, match.phaseEndsAt - Date.now());

    phaseTimers.set(
      match.id,
      setTimeout(() => {
        restartFullMatch(match);
      }, remaining)
    );
  } else {
    simulateBall('demo');

    simulatorInterval = setInterval(() => {
      simulateBall('demo').catch((error) => {
        console.error('Simulator error:', error);
      });
    }, 3000);
  }
}

// ======================================================
// 32. START SERVER
// ======================================================

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    await initializeProductionAdmin();
  } else {
    await initializeDemoUsers();
  }

  const match = initializeMatch();

  normalizeDemoMatch(match);

  saveMatches();

  server.listen(PORT, '0.0.0.0', () => {
    console.log('====================================');
    console.log('        KRIKBUZZ LIVE SERVER');
    console.log('====================================');
    console.log(`Server running on port ${PORT}`);
    console.log('Demo match ID: demo');
    console.log('Demo Admin: admin@krikbuzz.com');
    console.log('Demo Fan: fan@krikbuzz.com');
    console.log('T20 simulator: 1 ball every 3 seconds');
    console.log('Maximum overs: 20 per innings');
    console.log('Maximum wickets: 10 per innings');
    console.log('Innings break: 10 seconds');
    console.log('Match restart: 10 seconds after result');
    console.log('====================================');

    startSimulator();
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});

// ======================================================
// END OF KRIKBUZZ LIVE SERVER
// ======================================================
