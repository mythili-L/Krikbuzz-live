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

// ======================================================
// 1. APPLICATION CONFIGURATION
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

    return JSON.parse(content);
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
// 3. DEMO ADMIN ACCOUNT
// ======================================================

async function initializeAdmin() {
  const email = 'admin@krikbuzz.com';

  let admin = users.find((user) => user.email === email);

  if (!admin) {
    admin = {
      id: crypto.randomUUID(),
      name: 'Krikbuzz Admin',
      email,
      password: await bcrypt.hash('admin123', 12),
      role: 'admin',
      createdAt: new Date().toISOString(),
    };

    users.push(admin);
    saveUsers();

    console.log('Demo admin account created.');
  }
}

// ======================================================
// 4. DEMO MATCH INITIALIZATION
// ======================================================

function initializeMatch() {
  let match = matches.find((m) => m.id === 'demo');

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
      totalRuns: 0,
      wickets: 0,
      legalBalls: 0,
      seq: 0,
      target: null,
      createdAt: new Date().toISOString(),
    };

    matches.push(match);
    saveMatches();
  }
}

// ======================================================
// 5. AUTHENTICATION HELPERS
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

function authenticate(req, res, next) {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Authentication required',
    });
  }

  const token = header.split(' ')[1];

  try {
    req.user = jwt.verify(token, JWT_SECRET);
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
  });
});

// ======================================================
// 7. SIGNUP API
// ======================================================

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password, name } = req.body;

    if (!email || !password || !name) {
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

    if (users.some((u) => u.email === normalizedEmail)) {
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
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    console.error('Signup error:', error);

    res.status(500).json({
      error: 'Signup failed',
    });
  }
});

// ======================================================
// 8. LOGIN API
// ======================================================

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        error: 'Email and password are required',
      });
    }

    const user = users.find(
      (u) => u.email === String(email).trim().toLowerCase()
    );

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({
        error: 'Invalid email or password',
      });
    }

    const token = createToken(user);

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    console.error('Login error:', error);

    res.status(500).json({
      error: 'Login failed',
    });
  }
});

// ======================================================
// 9. MATCH API
// ======================================================

app.get('/api/matches', (req, res) => {
  res.json({
    matches,
  });
});

// ======================================================
// 10. SCOREBOARD CALCULATIONS
// ======================================================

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
    seq: match.seq,
  };
}

// ======================================================
// 11. BALL-BY-BALL HISTORY API
// ======================================================

app.get('/api/matches/:id/balls', (req, res) => {
  const match = matches.find((m) => m.id === req.params.id);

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
// 12. AI COMMENTARY
// ======================================================

async function generateCommentary(ball) {
  const fallback = createFallbackCommentary(ball);

  if (!GROQ_API_KEY) {
    return fallback;
  }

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
                'You are a cricket commentator. ' +
                'Write exactly one short commentary line using ONLY ' +
                'the supplied ball information. Do not invent player ' +
                'names, scores, match events or statistics.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                runs: ball.runs,
                extras: ball.extras,
                wicket: ball.wicket,
                legal: ball.legal,
                over: ball.over,
                ball: ball.ball,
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

    const commentary = data.choices?.[0]?.message?.content?.trim();

    return commentary || fallback;
  } catch (error) {
    console.error('AI commentary fallback:', error.message);
    return fallback;
  }
}

function createFallbackCommentary(ball) {
  if (ball.wicket) {
    return 'OUT! A wicket falls. The batting side loses a player.';
  }

  if (ball.extras > 0) {
    return `${ball.extras} extra run${ball.extras > 1 ? 's' : ''} added.`;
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

// ======================================================
// 13. PREDICTION SCORING
// ======================================================

const BUCKETS = ['0-5', '6-10', '11+'];

function getBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function getBucketDistance(first, second) {
  return Math.abs(BUCKETS.indexOf(first) - BUCKETS.indexOf(second));
}

function scoreCompletedOver(matchId, innings, overNumber) {
  const overBalls = balls.filter(
    (b) =>
      b.matchId === matchId && b.innings === innings && b.over === overNumber
  );

  if (!overBalls.some((b) => b.legal)) return;

  const actualRuns = overBalls.reduce(
    (sum, ball) => sum + ball.runs + ball.extras,
    0
  );

  const actualBucket = getBucket(actualRuns);

  const relevantPredictions = predictions.filter(
    (p) =>
      p.matchId === matchId &&
      p.innings === innings &&
      p.over === overNumber &&
      p.status === 'locked'
  );

  for (const prediction of relevantPredictions) {
    const distance = getBucketDistance(prediction.bucket, actualBucket);

    prediction.points = distance === 0 ? 10 : distance === 1 ? 3 : 0;

    prediction.actualRuns = actualRuns;
    prediction.actualBucket = actualBucket;
    prediction.status = 'scored';
    prediction.scoredAt = new Date().toISOString();
  }

  savePredictions();
}

// ======================================================
// 14. PREDICTION API
// ======================================================

app.post('/api/matches/:id/predictions', authenticate, (req, res) => {
  const match = matches.find((m) => m.id === req.params.id);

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

  if (innings !== match.innings) {
    return res.status(400).json({
      error: 'Invalid innings',
    });
  }

  const nextOver = Math.floor(match.legalBalls / 6) + 1;

  if (over !== nextOver) {
    return res.status(409).json({
      error: 'Predictions are only allowed for the next over',
    });
  }

  const existing = predictions.find(
    (p) =>
      p.matchId === match.id &&
      p.userId === req.user.id &&
      p.innings === innings &&
      p.over === over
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
// 15. LEADERBOARD API
// ======================================================

app.get('/api/matches/:id/leaderboard', authenticate, (req, res) => {
  const match = matches.find((m) => m.id === req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const totals = {};

  predictions
    .filter((p) => p.matchId === match.id)
    .forEach((p) => {
      if (!totals[p.userId]) {
        totals[p.userId] = 0;
      }

      totals[p.userId] += p.points || 0;
    });

  const leaderboard = Object.entries(totals)
    .map(([userId, points]) => {
      const user = users.find((u) => u.id === userId);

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
// 16. CHAT MODERATION
// ======================================================

const blockedWords = ['kill yourself', 'racial slur', 'death threat'];

async function moderateMessage(text) {
  const lower = text.toLowerCase();

  if (blockedWords.some((word) => lower.includes(word))) {
    return false;
  }

  if (!GROQ_API_KEY) {
    return true;
  }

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
                'Moderate a cricket fan chat message. ' +
                'Reject threats, targeted harassment, hate speech, ' +
                'and severe abuse. Ordinary cricket banter is allowed. ' +
                'Reply with exactly ALLOW or BLOCK.',
            },
            {
              role: 'user',
              content: text,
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

    // Fail closed when AI moderation is unavailable.
    return false;
  }
}

// ======================================================
// 17. CHAT RATE LIMIT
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
// 18. FAN CHAT API
// ======================================================

app.post('/api/matches/:id/chat', authenticate, async (req, res) => {
  const match = matches.find((m) => m.id === req.params.id);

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

  const user = users.find((u) => u.id === req.user.id);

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
// 19. CHAT HISTORY API
// ======================================================

app.get('/api/matches/:id/chat', authenticate, (req, res) => {
  const match = matches.find((m) => m.id === req.params.id);

  if (!match) {
    return res.status(404).json({
      error: 'Match not found',
    });
  }

  const history = chats.filter((c) => c.matchId === match.id).slice(-100);

  res.json({
    messages: history,
  });
});

// ======================================================
// 20. ASK THE MATCH - DATA-BASED ANSWERS
// ======================================================

function calculatePlayerStats(matchId, innings) {
  const matchBalls = balls.filter(
    (b) => b.matchId === matchId && b.innings === innings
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
    (b) => b.matchId === matchId && b.innings === innings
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

    const top = batters.sort((a, b) => b.runs - a.runs)[0];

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

    const top = bowlers.sort((a, b) => b.wickets - a.wickets)[0];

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
  const match = matches.find((m) => m.id === req.params.id);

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

  const answer = answerMatchQuestion(match, question);

  res.json({
    answer,
  });
});

// ======================================================
// 21. BALL SIMULATOR
// ======================================================

const batters = [
  'Rohit Sharma',
  'Virat Kohli',
  'Shubman Gill',
  'KL Rahul',
  'Suryakumar Yadav',
];

const bowlers = [
  'Mitchell Starc',
  'Pat Cummins',
  'Josh Hazlewood',
  'Adam Zampa',
];

function createSimulatedBall(match) {
  const outcomes = [
    { runs: 0, weight: 30 },
    { runs: 1, weight: 30 },
    { runs: 2, weight: 15 },
    { runs: 3, weight: 3 },
    { runs: 4, weight: 15 },
    { runs: 6, weight: 7 },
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

  const wicket = match.wickets < 10 && Math.random() < 0.06;

  const legal = true;

  const batter = batters[Math.min(match.wickets, batters.length - 1)];

  const bowler = bowlers[Math.floor(match.legalBalls / 6) % bowlers.length];

  return {
    runs: wicket ? 0 : runs,
    batterRuns: wicket ? 0 : runs,
    extras: 0,
    legal,
    wicket,
    wicketType: wicket ? 'bowled' : null,
    batter,
    bowler,
    bye: false,
    legBye: false,
  };
}

const matchLocks = new Set();

// ======================================================
// 22. CREATE AND BROADCAST A BALL
// ======================================================

async function simulateBall(matchId = 'demo') {
  if (matchLocks.has(matchId)) {
    return null;
  }

  matchLocks.add(matchId);

  try {
    const match = matches.find((m) => m.id === matchId);

    if (!match || match.status !== 'LIVE') {
      return null;
    }

    const previousOver = Math.floor(match.legalBalls / 6) + 1;

    const delivery = createSimulatedBall(match);

    const nextSeq = match.seq + 1;

    const ballNumber = (match.legalBalls % 6) + 1;

    const ball = {
      id: crypto.randomUUID(),
      matchId,
      seq: nextSeq,
      innings: match.innings,
      over: previousOver,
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

    // Update authoritative scoreboard.
    match.totalRuns += ball.runs + ball.extras;

    if (ball.wicket) {
      match.wickets++;
    }

    if (ball.legal) {
      match.legalBalls++;
    }

    match.seq = nextSeq;

    balls.push(ball);

    // Persist before notifying connected clients.
    saveBalls();
    saveMatches();

    // Broadcast only the sequence number.
    // Clients retrieve the authoritative ball from the API.
    //
    // A distributed deployment should publish this event
    // through Redis Pub/Sub and use the Socket.IO Redis adapter
    // so multiple server instances share the same fan-out.

    broadcastBall(matchId, {
      type: 'ball',
      seq: ball.seq,
    });

    // AI commentary must never block the live ball feed.
    generateCommentary(ball).then((commentary) => {
      ball.commentary = commentary;
      saveBalls();

      io.to(matchId).emit('commentary', {
        seq: ball.seq,
        commentary,
      });
    });

    // Score completed overs and their predictions.
    const newOver = Math.floor(match.legalBalls / 6) + 1;

    if (match.legalBalls > 0 && match.legalBalls % 6 === 0) {
      scoreCompletedOver(matchId, match.innings, previousOver);
    }

    io.to(matchId).emit('scoreboard', {
      type: 'scoreboard',
      scoreboard: getScoreboard(match),
    });

    return ball;
  } finally {
    matchLocks.delete(matchId);
  }
}

// ======================================================
// 23. WEBSOCKET REPLAY AND LIVE FAN-OUT
// ======================================================

// We maintain connected match clients ourselves so that
// replayed balls always arrive before live ball notifications.
//
// Each connection has a replay buffer. While its missed balls
// are being sent, new live events are queued for that socket.

const matchClients = new Map();

function broadcastBall(matchId, event) {
  const clients = matchClients.get(matchId);

  if (!clients) return;

  for (const client of clients) {
    if (client.replaying) {
      client.buffer.push(event);
    } else {
      client.socket.emit('ball', event);
    }
  }
}

io.on('connection', (socket) => {
  const matchId = String(socket.handshake.query.matchId || 'demo');

  const since = Number(socket.handshake.query.since || 0);

  if (!Number.isSafeInteger(since) || since < 0) {
    socket.disconnect(true);
    return;
  }

  const match = matches.find((m) => m.id === matchId);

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

  // Replaying from the stored sequence number.
  const missedBalls = balls
    .filter((b) => b.matchId === matchId && b.seq > since)
    .sort((a, b) => a.seq - b.seq);

  const missedCount = missedBalls.length;

  // Replay in sequence order.
  for (const ball of missedBalls) {
    socket.emit('ball', {
      type: 'ball',
      seq: ball.seq,
    });
  }

  // Any live events that arrived during replay must be
  // delivered after historical events and without duplicates.
  client.buffer
    .sort((a, b) => a.seq - b.seq)
    .forEach((event) => {
      if (event.seq > match.seq - client.buffer.length) {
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
// 24. ADMIN SIMULATE API
// ======================================================

app.post(
  '/api/matches/:id/simulate',
  authenticate,
  requireAdmin,
  async (req, res) => {
    const match = matches.find((m) => m.id === req.params.id);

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
// 25. STATIC FRONTEND
// ======================================================

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ======================================================
// 26. ERROR HANDLER
// ======================================================

app.use((err, req, res, next) => {
  console.error('Server error:', err);

  res.status(500).json({
    error: 'Internal server error',
  });
});

// ======================================================
// 27. START AUTOMATIC DEMO SIMULATOR
// ======================================================

let simulatorInterval = null;

function startSimulator() {
  if (simulatorInterval) return;

  console.log('Demo match simulator started.');

  // First ball is generated immediately.
  simulateBall('demo');

  // One ball every 3 seconds.
  simulatorInterval = setInterval(() => {
    simulateBall('demo').catch((error) => {
      console.error('Simulator error:', error);
    });
  }, 3000);
}

// ======================================================
// 28. START SERVER
// ======================================================

async function startServer() {
  await initializeAdmin();

  initializeMatch();

  server.listen(PORT, '0.0.0.0', () => {
    console.log('------------------------------------');
    console.log('       KRIKBUZZ LIVE SERVER');
    console.log('------------------------------------');
    console.log(`Server running on port ${PORT}`);
    console.log('Demo match ID: demo');
    console.log('Admin: admin@krikbuzz.com');
    console.log('Admin password: admin123');
    console.log('Simulator: 1 ball every 3 seconds');
    console.log('------------------------------------');

    startSimulator();
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});

// ======================================================
// END OF KRIKBUZZ LIVE BACKEND
// ======================================================
