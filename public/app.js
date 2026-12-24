'use strict';

// ======================================================
// KRIKBUZZ LIVE - FRONTEND APPLICATION
// ======================================================

// ======================================================
// 1. CONFIGURATION
// ======================================================

const API_BASE = '/api';
const MATCH_ID = 'demo';

let token = localStorage.getItem('krikbuzz_token');
let currentUser = null;

try {
  currentUser = JSON.parse(localStorage.getItem('krikbuzz_user') || 'null');
} catch {
  currentUser = null;
}

let socket = null;
let lastSeq = Number(sessionStorage.getItem('krikbuzz_last_seq') || 0);
let scoreboard = null;

let recentBalls = [];
let commentaryMap = new Map();
let chatMessageIds = new Set();

let predictionTimerInterval = null;
let predictionSeconds = 15;
let currentPredictionOver = null;

let isSyncingBalls = false;
let syncRequested = false;

let speechRecognition = null;

const processedBallSeq = new Set();

// ======================================================
// 2. DOM HELPERS
// ======================================================

function $(id) {
  return document.getElementById(id);
}

function show(element) {
  if (element) element.classList.remove('hidden');
}

function hide(element) {
  if (element) element.classList.add('hidden');
}

function setText(id, value) {
  const element = $(id);
  if (element) element.textContent = value;
}

function showError(id, message) {
  const element = $(id);
  if (!element) return;

  element.textContent = message;
  show(element);
}

function clearError(id) {
  const element = $(id);
  if (!element) return;

  element.textContent = '';
  hide(element);
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;',
    };

    return entities[character];
  });
}

function formatTime(dateString) {
  const date = new Date(dateString);

  if (Number.isNaN(date.getTime())) return '';

  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ======================================================
// 3. API REQUEST HELPER
// ======================================================

async function apiRequest(endpoint, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
  });

  let data = {};

  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    if (response.status === 401 && token) {
      logout('Your session has expired. Please login again.');
    }

    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

// ======================================================
// 4. ROLE AND AUTHENTICATION HELPERS
// ======================================================

let selectedLoginRole = 'fan';

function saveLoginSession(data) {
  if (!data || !data.token || !data.user) {
    throw new Error('Invalid login response from server.');
  }

  token = data.token;
  currentUser = data.user;

  localStorage.setItem('krikbuzz_token', token);
  localStorage.setItem('krikbuzz_user', JSON.stringify(currentUser));

  sessionStorage.setItem('krikbuzz_token', token);
  sessionStorage.setItem('krikbuzz_user', JSON.stringify(currentUser));
}

function getLandingMessage() {
  const message = new URLSearchParams(location.search).get('error');

  if (message === 'admin') {
    return 'Admin only. Please login with an admin account.';
  }

  if (message === 'login') {
    return 'Please login to continue.';
  }

  return '';
}

function showLandingMessage(message) {
  const element = $('landingMessage');

  if (element) {
    element.textContent = message || '';
  }
}

function openAuthPanel(role, mode = 'login') {
  selectedLoginRole = role;

  const panel = $('authPanel');
  const loginForm = $('loginForm');
  const signupForm = $('signupForm');

  if (!panel || !loginForm || !signupForm) return;

  panel.style.display = 'block';

  setText('authRoleLabel', role === 'admin' ? 'Admin Access' : 'Fan Access');

  setText(
    'authTitle',
    mode === 'signup'
      ? 'Create Fan Account'
      : role === 'admin'
      ? 'Admin Login'
      : 'Fan Login'
  );

  loginForm.style.display = mode === 'login' ? 'block' : 'none';
  signupForm.style.display = mode === 'signup' ? 'block' : 'none';

  const switchArea = $('authSwitch');

  if (switchArea) {
    switchArea.style.display = role === 'fan' ? 'block' : 'none';
  }

  setText(
    'authSwitchText',
    mode === 'signup' ? 'Already registered?' : 'New Fan?'
  );

  const switchButton = $('switchAuthBtn');

  if (switchButton) {
    switchButton.textContent = mode === 'signup' ? 'Login' : 'Sign Up';
  }

  clearError('loginError');
  clearError('signupError');

  panel.scrollIntoView({
    behavior: 'smooth',
    block: 'center',
  });
}

function closeAuthPanel() {
  const panel = $('authPanel');

  if (panel) {
    panel.style.display = 'none';
  }

  clearError('loginError');
  clearError('signupError');
}

function redirectAfterLogin() {
  if (!currentUser) return;

  if (currentUser.role === 'admin') {
    location.replace('/admin.html');
    return;
  }

  if (currentUser.role === 'fan') {
    location.replace('/fan.html');
    return;
  }

  throw new Error('Unknown user role. Please contact the administrator.');
}

// ======================================================
// 5. ONE-CLICK DEMO LOGIN
// ======================================================

async function demoLogin(role) {
  const button = role === 'admin' ? $('demoAdminBtn') : $('demoFanBtn');

  const originalText = button ? button.textContent : '';

  if (button) {
    button.disabled = true;
    button.textContent = 'Logging in...';
  }

  showLandingMessage('');

  try {
    const response = await fetch(
      `/api/auth/demo?role=${encodeURIComponent(role)}`
    );

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Demo login failed.');
    }

    if (!data.user || data.user.role !== role) {
      throw new Error('Incorrect role returned by demo login.');
    }

    saveLoginSession(data);

    redirectAfterLogin();
  } catch (error) {
    console.error('Demo login error:', error);
    showLandingMessage(error.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

// ======================================================
// 6. NORMAL LOGIN
// ======================================================

async function handleLogin(event) {
  event.preventDefault();

  clearError('loginError');

  const email = $('loginEmail').value.trim();
  const password = $('loginPassword').value;

  const button = $('loginSubmitBtn');

  if (!email || !password) {
    showError('loginError', 'Enter your email and password.');
    return;
  }

  if (button) {
    button.disabled = true;
    button.textContent = 'Logging in...';
  }

  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Login failed.');
    }

    if (!data.user || !data.token) {
      throw new Error('Invalid login response from server.');
    }

    if (data.user.role !== selectedLoginRole) {
      throw new Error(
        selectedLoginRole === 'admin'
          ? 'This account does not have admin access.'
          : 'Please use an account with fan access.'
      );
    }

    saveLoginSession(data);

    $('loginForm').reset();

    redirectAfterLogin();
  } catch (error) {
    showError('loginError', error.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'Login';
    }
  }
}

// ======================================================
// 7. FAN SIGNUP
// ======================================================

async function handleSignup(event) {
  event.preventDefault();

  clearError('signupError');

  const name = $('signupName').value.trim();
  const email = $('signupEmail').value.trim();
  const password = $('signupPassword').value;

  const button = $('signupSubmitBtn');

  if (!name || !email || !password) {
    showError('signupError', 'Please fill in all fields.');
    return;
  }

  if (password.length < 8) {
    showError('signupError', 'Password must contain at least 8 characters.');
    return;
  }

  if (button) {
    button.disabled = true;
    button.textContent = 'Creating account...';
  }

  try {
    const response = await fetch('/api/auth/signup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name,
        email,
        password,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || 'Signup failed.');
    }

    if (!data.user || data.user.role !== 'fan') {
      throw new Error('New accounts must have the fan role.');
    }

    saveLoginSession(data);

    $('signupForm').reset();

    redirectAfterLogin();
  } catch (error) {
    showError('signupError', error.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'Create Fan Account';
    }
  }
}

// ======================================================
// 8. LOGOUT
// ======================================================

function logout(message = '') {
  if (socket) {
    socket.disconnect();
    socket = null;
  }

  token = null;
  currentUser = null;

  localStorage.removeItem('krikbuzz_token');
  localStorage.removeItem('krikbuzz_user');

  sessionStorage.removeItem('krikbuzz_token');
  sessionStorage.removeItem('krikbuzz_user');
  sessionStorage.removeItem('krikbuzz_last_seq');

  if (predictionTimerInterval) {
    clearInterval(predictionTimerInterval);
    predictionTimerInterval = null;
  }

  location.replace(message ? '/index.html?error=login' : '/index.html');
}

// ======================================================
// 9. OPEN FAN APPLICATION
// ======================================================

async function openApplication() {
  if (!token || !currentUser) {
    location.replace('/index.html?error=login');
    return;
  }

  if (currentUser.role !== 'fan') {
    if (currentUser.role === 'admin') {
      location.replace('/admin.html');
    } else {
      location.replace('/index.html?error=login');
    }

    return;
  }

  hide($('authScreen'));

  show($('appScreen'));
  show($('bottomNav'));

  setText('headerUserName', currentUser.name);
  setText('headerUserRole', currentUser.role.toUpperCase());

  showPage('live');

  try {
    await loadInitialData();

    connectSocket();

    startPredictionTimer();
  } catch (error) {
    console.error('Fan application initialization:', error);

    setText('scoreStatus', 'Unable to load match data. Please refresh.');
  }
}

// ======================================================
// 10. INITIAL DATA LOADING
// ======================================================

async function loadInitialData() {
  const data = await apiRequest('/matches');

  const match = data.matches.find((item) => item.id === MATCH_ID);

  if (!match) {
    throw new Error('Demo match not found.');
  }

  scoreboard = match;

  updateScoreboard({
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    runs: match.totalRuns,
    wickets: match.wickets,
    overs: `${Math.floor(match.legalBalls / 6)}.${match.legalBalls % 6}`,
    legalBalls: match.legalBalls,
    runRate:
      match.legalBalls === 0
        ? '0.00'
        : (match.totalRuns / (match.legalBalls / 6)).toFixed(2),
    seq: match.seq,
    innings: match.innings,
    matchStatus: match.matchStatus,
  });

  await syncBalls();
  await loadChatHistory();
  await loadLeaderboard();

  updatePredictionOver(match);

  setText('scoreStatus', 'Live match data loaded.');
}

// ======================================================
// 11. SCOREBOARD
// ======================================================

function updateScoreboard(data) {
  scoreboard = {
    ...scoreboard,
    ...data,
  };

  const runs = data.runs ?? data.totalRuns ?? 0;
  const wickets = data.wickets ?? 0;

  setText('scoreValue', `${runs}/${wickets}`);
  setText('oversValue', data.overs || '0.0');
  setText('runRateValue', data.runRate || '0.00');
  setText('wicketsValue', wickets);

  setText('scorecardScore', `${runs}/${wickets}`);
  setText('scorecardOvers', data.overs || '0.0');
  setText('scorecardRate', data.runRate || '0.00');
  setText('scorecardWickets', wickets);
  setText('scorecardBalls', data.legalBalls || 0);

  if (data.battingTeam) {
    setText('battingTeam', data.battingTeam);
  }

  if (data.bowlingTeam) {
    setText('bowlingTeam', data.bowlingTeam);
  }

  if (data.innings) {
    setText('inningsNumber', data.innings);
  }

  if (data.matchStatus) {
    setText('scoreStatus', data.matchStatus);
  } else if (Number.isInteger(data.seq)) {
    setText('scoreStatus', `Latest delivery: #${data.seq}`);
  }

  updatePredictionOver(scoreboard);
}

// ======================================================
// 12. LAST SIX BALLS
// ======================================================

function getBallLabel(ball) {
  if (ball.wicket) return 'W';

  if (ball.extras > 0) {
    return `${ball.runs + ball.extras}`;
  }

  return String(ball.runs);
}

function getBallClass(ball) {
  if (ball.wicket) return 'wicket';
  if (ball.runs === 6) return 'six';
  if (ball.runs === 4) return 'four';
  if (ball.runs === 0) return 'dot';

  return 'normal';
}

function updateLastBalls() {
  const container = $('lastBalls');

  if (!container) return;

  container.innerHTML = '';

  const latest = recentBalls.slice(-6);
  const emptyCount = Math.max(0, 6 - latest.length);

  for (let i = 0; i < emptyCount; i++) {
    const pill = document.createElement('span');

    pill.className = 'ball-pill';
    pill.textContent = '-';

    container.appendChild(pill);
  }

  latest.forEach((ball) => {
    const pill = document.createElement('span');

    pill.className = `ball-pill ${getBallClass(ball)}`;
    pill.textContent = getBallLabel(ball);
    pill.title = `Over ${ball.over}.${ball.ball}`;

    container.appendChild(pill);
  });
}

// ======================================================
// 13. BALL-BY-BALL RENDERING
// ======================================================

function renderBall(ball) {
  const feed = $('scorecardFeed');

  if (!feed) return;

  const empty = feed.querySelector('.empty-state');

  if (empty) empty.remove();

  const existing = document.getElementById(`scorecard-ball-${ball.seq}`);

  if (existing) return;

  const item = document.createElement('div');

  item.id = `scorecard-ball-${ball.seq}`;
  item.className = 'commentary-item';

  const outcome = ball.wicket
    ? 'WICKET'
    : ball.runs === 6
    ? 'SIX'
    : ball.runs === 4
    ? 'FOUR'
    : `${ball.runs + ball.extras} RUN(S)`;

  const heading = document.createElement('div');

  heading.className = 'flex justify-between items-center font-semibold text-sm';

  const overText = document.createElement('span');
  overText.textContent = `Over ${ball.over}.${ball.ball}`;

  const result = document.createElement('span');
  result.textContent = outcome;
  result.className = ball.wicket ? 'text-red-400' : 'text-green-400';

  heading.append(overText, result);

  const description = document.createElement('p');

  description.className = 'text-xs text-gray-400 mt-2';

  description.textContent = ball.wicket
    ? `${ball.batter || 'Batter'} dismissed.`
    : `${ball.batter || 'Batter'} scored ${ball.batterRuns ?? ball.runs} runs.`;

  item.append(heading, description);

  feed.prepend(item);
}

// ======================================================
// 14. COMMENTARY FEED
// ======================================================

function addCommentary(ball, commentary) {
  const container = $('commentaryFeed');

  if (!container) return;

  const empty = container.querySelector('.empty-state');

  if (empty) empty.remove();

  let item = document.getElementById(`commentary-${ball.seq}`);

  if (!item) {
    item = document.createElement('div');

    item.id = `commentary-${ball.seq}`;
    item.className = 'commentary-item';

    container.prepend(item);
  }

  item.replaceChildren();

  const heading = document.createElement('div');

  heading.className = 'flex justify-between items-center mb-2';

  const over = document.createElement('span');

  over.className = 'text-xs text-green-400 font-bold';
  over.textContent = `OVER ${ball.over}.${ball.ball}`;

  const label = document.createElement('span');

  label.className = 'text-xs text-gray-500';
  label.textContent = 'AI COMMENTARY';

  heading.append(over, label);

  const message = document.createElement('p');

  message.className = 'text-sm text-gray-200';
  message.textContent = commentary;

  item.append(heading, message);

  commentaryMap.set(ball.seq, commentary);

  while (commentaryMap.size > 30) {
    const firstKey = commentaryMap.keys().next().value;
    commentaryMap.delete(firstKey);
  }
}

// ======================================================
// 15. PROCESS A BALL
// ======================================================

function processBall(ball) {
  if (!ball || !Number.isInteger(ball.seq)) return;

  if (processedBallSeq.has(ball.seq)) return;

  processedBallSeq.add(ball.seq);

  lastSeq = Math.max(lastSeq, ball.seq);

  sessionStorage.setItem('krikbuzz_last_seq', String(lastSeq));

  recentBalls.push(ball);

  if (recentBalls.length > 50) {
    recentBalls.shift();
  }

  updateLastBalls();
  renderBall(ball);

  if (ball.commentary) {
    addCommentary(ball, ball.commentary);
  }

  setText('scoreStatus', `Live delivery #${ball.seq}`);

  if (ball.legal) {
    updatePredictionOver({
      legalBalls: ball.over * 6 + ball.ball,
      innings: ball.innings,
    });
  }
}

// ======================================================
// 16. RECONNECT AND MISSED BALL RECOVERY
// ======================================================

async function syncBalls() {
  if (isSyncingBalls) {
    syncRequested = true;
    return;
  }

  isSyncingBalls = true;

  try {
    do {
      syncRequested = false;

      const data = await apiRequest(
        `/matches/${MATCH_ID}/balls?since=${lastSeq}`
      );

      const missed = (data.balls || []).sort((a, b) => a.seq - b.seq);

      for (const ball of missed) {
        if (ball.seq <= lastSeq) continue;

        processBall(ball);
      }

      if (missed.length > 0) {
        updateScoreboardFromBalls();
      }
    } while (syncRequested);
  } catch (error) {
    console.error('Ball synchronization failed:', error);

    setText('scoreStatus', 'Unable to synchronize live balls.');
  } finally {
    isSyncingBalls = false;
  }
}

// ======================================================
// 17. REBUILD SCOREBOARD AFTER REPLAY
// ======================================================

function updateScoreboardFromBalls() {
  if (!scoreboard) return;

  updateLastBalls();
}

// ======================================================
// 18. SOCKET CONNECTION
// ======================================================

function connectSocket() {
  if (!token) return;

  if (socket) {
    socket.disconnect();
    socket = null;
  }

  socket = io({
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    query: {
      matchId: MATCH_ID,
      since: String(lastSeq),
    },
  });

  socket.on('connect', () => {
    console.log('Connected to live match.');

    hide($('connectionBanner'));

    syncBalls();

    socket.emit('client_ready', {
      lastSeq,
    });
  });

  socket.on('disconnect', () => {
    show($('connectionBanner'));

    setText('connectionText', 'Connection lost... Reconnecting');
  });

  socket.io.on('reconnect_attempt', () => {
    socket.io.opts.query.since = String(lastSeq);

    show($('connectionBanner'));
  });

  socket.on('connect_error', (error) => {
    console.error('Socket connection error:', error.message);

    show($('connectionBanner'));
  });

  socket.on('ball', (event) => {
    if (!event || !Number.isInteger(event.seq)) return;

    syncBalls();
  });

  socket.on('replay_complete', (event) => {
    const missed = Number(event.missed || 0);

    if (missed > 0) {
      setText('missedBallsCount', missed);

      show($('missedBallsPopup'));

      setTimeout(() => {
        hide($('missedBallsPopup'));
      }, 3500);
    }

    syncBalls();
  });

  socket.on('scoreboard', (event) => {
    if (event && event.scoreboard) {
      updateScoreboard(event.scoreboard);
    }
  });

  socket.on('innings_break', (event) => {
    setText('scoreStatus', 'Innings Break');
    if (event?.scoreboard) updateScoreboard(event.scoreboard);
  });

  socket.on('innings_started', (event) => {
    recentBalls = [];
    processedBallSeq.clear();

    if (event?.scoreboard) {
      updateScoreboard(event.scoreboard);
    }

    updateLastBalls();
    setText('scoreStatus', 'Second innings started');
  });

  socket.on('match_ended', (event) => {
    if (event?.scoreboard) {
      updateScoreboard(event.scoreboard);
    }

    setText('scoreStatus', 'Match Ended');
  });

  socket.on('match_restarted', (event) => {
    recentBalls = [];
    processedBallSeq.clear();

    if (event?.scoreboard) {
      updateScoreboard(event.scoreboard);
    }

    updateLastBalls();
    setText('scoreStatus', 'New match started');
  });

  socket.on('commentary', (event) => {
    if (!event || !event.commentary) return;

    const ball = recentBalls.find((item) => item.seq === event.seq);

    if (ball) {
      addCommentary(ball, event.commentary);
    }
  });

  socket.on('chat', (message) => {
    renderChatMessage(message);
  });

  socket.on('error_message', (error) => {
    console.error('Socket server error:', error);
  });
}

// ======================================================
// 19. PREDICTION OVER CALCULATION
// ======================================================

function updatePredictionOver(match) {
  const legalBalls = Number(match.legalBalls || 0);

  const nextOver = Math.floor(legalBalls / 6) + 1;

  setText('nextOverNumber', nextOver);
  setText('predictionPageOver', nextOver);

  if (currentPredictionOver !== nextOver) {
    currentPredictionOver = nextOver;

    predictionSeconds = 15;

    setText('predictionTimer', predictionSeconds);

    clearPredictionSelection();

    setText(
      'predictionStatus',
      'Choose your prediction before the over begins!'
    );

    setText('predictionPageStatus', 'Waiting for your prediction...');
  }
}

// ======================================================
// 20. PREDICTION TIMER
// ======================================================

function startPredictionTimer() {
  if (predictionTimerInterval) {
    clearInterval(predictionTimerInterval);
  }

  predictionTimerInterval = setInterval(() => {
    if (predictionSeconds > 0) {
      predictionSeconds--;
      setText('predictionTimer', predictionSeconds);
    } else {
      setText(
        'predictionStatus',
        'Prediction countdown finished. Check whether the over is still open.'
      );
    }
  }, 1000);
}

// ======================================================
// 21. PREDICTION BUTTONS
// ======================================================

function clearPredictionSelection() {
  document.querySelectorAll('.prediction-option').forEach((button) => {
    button.classList.remove('selected');
  });
}

async function submitPrediction(bucket) {
  clearError('predictionPageStatus');

  const buttons = document.querySelectorAll('.prediction-option');

  buttons.forEach((button) => {
    button.disabled = true;
  });

  setText('predictionStatus', 'Submitting prediction...');

  try {
    const innings = scoreboard?.innings || 1;

    const data = await apiRequest(`/matches/${MATCH_ID}/predictions`, {
      method: 'POST',
      body: JSON.stringify({
        innings,
        over: currentPredictionOver,
        bucket,
      }),
    });

    clearPredictionSelection();

    buttons.forEach((button) => {
      if (button.dataset.bucket === bucket) {
        button.classList.add('selected');
      }
    });

    setText('predictionStatus', `Prediction locked: ${bucket} runs!`);

    setText('predictionPageStatus', `Your prediction: ${bucket} runs`);

    await loadLeaderboard();
  } catch (error) {
    setText('predictionStatus', error.message);
    setText('predictionPageStatus', error.message);
  } finally {
    buttons.forEach((button) => {
      button.disabled = false;
    });
  }
}

// ======================================================
// 22. LEADERBOARD
// ======================================================

async function loadLeaderboard() {
  try {
    const data = await apiRequest(`/matches/${MATCH_ID}/leaderboard`);

    renderLeaderboard(data);
  } catch (error) {
    console.error('Leaderboard error:', error);
  }
}

function renderLeaderboard(data) {
  const list = $('leaderboardList');

  if (!list) return;

  const entries = data.leaderboard || [];

  list.innerHTML = '';

  const podiumIds = [
    ['firstName', 'firstPoints'],
    ['secondName', 'secondPoints'],
    ['thirdName', 'thirdPoints'],
  ];

  podiumIds.forEach(([nameId, pointsId], index) => {
    const entry = entries[index];

    setText(nameId, entry ? entry.name : '-');
    setText(pointsId, entry ? entry.points : 0);
  });

  if (entries.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        No rankings available yet.
      </div>
    `;

    hide($('yourRankCard'));
    return;
  }

  entries.forEach((entry) => {
    const item = document.createElement('div');

    item.className = 'leaderboard-item';

    if (entry.userId === currentUser.id) {
      item.classList.add('your-rank-card');
    }

    const rank = document.createElement('span');

    rank.className = 'font-bold text-green-400';
    rank.textContent = `#${entry.rank}`;

    const name = document.createElement('span');

    name.className = 'flex-1 text-sm font-semibold';

    name.textContent =
      entry.userId === currentUser.id ? `${entry.name} (You)` : entry.name;

    const points = document.createElement('span');

    points.className = 'font-bold text-yellow-400';
    points.textContent = `${entry.points} pts`;

    item.append(rank, name, points);

    list.appendChild(item);
  });

  if (data.yourRank) {
    show($('yourRankCard'));

    setText('yourRank', `#${data.yourRank.rank}`);
    setText('yourPoints', `${data.yourRank.points} Points`);
  } else {
    hide($('yourRankCard'));
  }
}

// ======================================================
// 23. CHAT HISTORY
// ======================================================

async function loadChatHistory() {
  try {
    const data = await apiRequest(`/matches/${MATCH_ID}/chat`);

    const container = $('chatMessages');

    if (!container) return;

    container.innerHTML = '';

    chatMessageIds.clear();

    if (!data.messages || data.messages.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="text-3xl mb-2">💬</div>
          No chats yet, be first to cheer!
        </div>
      `;

      return;
    }

    data.messages.forEach((message) => {
      renderChatMessage(message);
    });
  } catch (error) {
    console.error('Chat history error:', error);
  }
}

// ======================================================
// 24. RENDER CHAT MESSAGE
// ======================================================

function renderChatMessage(message) {
  const container = $('chatMessages');

  if (!container || !message) return;

  if (chatMessageIds.has(message.id)) return;

  chatMessageIds.add(message.id);

  const empty = container.querySelector('.empty-state');

  if (empty) empty.remove();

  const ownMessage = message.userId === currentUser.id;

  const wrapper = document.createElement('div');

  wrapper.className = ownMessage ? 'chat-message own-message' : 'chat-message';

  const header = document.createElement('div');

  header.className = 'flex justify-between items-center gap-3';

  const name = document.createElement('span');

  name.className = 'text-xs font-bold text-green-400';
  name.textContent = ownMessage ? 'You' : message.name;

  const time = document.createElement('span');

  time.className = 'text-[10px] text-gray-500';
  time.textContent = formatTime(message.createdAt);

  header.append(name, time);

  const textElement = document.createElement('p');

  textElement.className = 'text-sm mt-2 break-words';
  textElement.textContent = message.text;

  wrapper.append(header, textElement);

  container.appendChild(wrapper);

  container.scrollTop = container.scrollHeight;

  if (chatMessageIds.size > 200) {
    chatMessageIds.clear();
    chatMessageIds.add(message.id);
  }
}

// ======================================================
// 25. SEND CHAT MESSAGE
// ======================================================

async function sendChatMessage(event) {
  event.preventDefault();

  clearError('chatError');

  const input = $('chatInput');

  const message = input.value.trim();

  if (!message) return;

  const button = $('chatForm').querySelector('button[type="submit"]');

  if (button) button.disabled = true;

  try {
    const data = await apiRequest(`/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      body: JSON.stringify({
        text: message,
      }),
    });

    renderChatMessage(data.message);

    input.value = '';
  } catch (error) {
    showError('chatError', error.message);
  } finally {
    if (button) button.disabled = false;

    input.focus();
  }
}

// ======================================================
// 26. ASK THE MATCH
// ======================================================

async function askMatch(question) {
  question = question.trim();

  if (!question) return;

  const input = $('askInput');

  if (input) input.value = question;

  clearError('askError');

  setText('aiAnswer', '🤖 Checking the stored match data...');

  const button = $('askForm')?.querySelector('button[type="submit"]');

  if (button) button.disabled = true;

  try {
    const data = await apiRequest(`/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      body: JSON.stringify({
        question,
      }),
    });

    setText('aiAnswer', data.answer);
  } catch (error) {
    showError('askError', error.message);

    setText('aiAnswer', "Sorry, I couldn't retrieve the match information.");
  } finally {
    if (button) button.disabled = false;
  }
}

// ======================================================
// 27. VOICE INPUT
// ======================================================

function setupVoiceInput() {
  const SpeechRecognition =
    window.SpeechRecognition || window.webkitSpeechRecognition;

  const voiceButton = $('voiceBtn');

  if (!voiceButton) return;

  if (!SpeechRecognition) {
    voiceButton.disabled = true;

    voiceButton.title = 'Voice input is not supported by this browser.';

    return;
  }

  speechRecognition = new SpeechRecognition();

  speechRecognition.lang = 'en-IN';
  speechRecognition.continuous = false;
  speechRecognition.interimResults = false;

  speechRecognition.onstart = () => {
    voiceButton.textContent = '🔴';
    voiceButton.title = 'Listening...';
  };

  speechRecognition.onresult = (event) => {
    const transcript = event.results[0][0].transcript;

    $('askInput').value = transcript;
  };

  speechRecognition.onerror = (event) => {
    showError('askError', `Voice input error: ${event.error}`);
  };

  speechRecognition.onend = () => {
    voiceButton.textContent = '🎤';
    voiceButton.title = 'Voice input';
  };

  voiceButton.addEventListener('click', () => {
    try {
      speechRecognition.start();
    } catch (error) {
      console.error('Voice recognition:', error);
    }
  });
}

// ======================================================
// 28. NAVIGATION
// ======================================================

function showPage(page) {
  const pages = [
    'live',
    'scorecard',
    'predictions',
    'leaderboard',
    'chat',
    'ask',
  ];

  if (!pages.includes(page)) return;

  document.querySelectorAll('.page-section').forEach((section) => {
    section.classList.remove('active-section');
  });

  const target = $(`${page}Section`);

  if (target) {
    target.classList.add('active-section');
  }

  document.querySelectorAll('.nav-item').forEach((button) => {
    button.classList.toggle('active', button.dataset.page === page);
  });

  if (page === 'leaderboard') {
    loadLeaderboard();
  }

  if (page === 'chat') {
    loadChatHistory();
  }

  window.scrollTo({
    top: 0,
    behavior: 'smooth',
  });
}

// ======================================================
// 29. EVENT LISTENERS
// ======================================================

// Demo login buttons

$('demoAdminBtn')?.addEventListener('click', () => {
  demoLogin('admin');
});

$('demoFanBtn')?.addEventListener('click', () => {
  demoLogin('fan');
});

// Login panels

$('adminLoginBtn')?.addEventListener('click', () => {
  openAuthPanel('admin', 'login');
});

$('fanLoginBtn')?.addEventListener('click', () => {
  openAuthPanel('fan', 'login');
});

$('closeAuthBtn')?.addEventListener('click', closeAuthPanel);

// Login and signup switching

$('switchAuthBtn')?.addEventListener('click', () => {
  if (selectedLoginRole !== 'fan') return;

  const signupVisible = $('signupForm')?.style.display === 'block';

  openAuthPanel('fan', signupVisible ? 'login' : 'signup');
});

// Authentication forms

$('loginForm')?.addEventListener('submit', handleLogin);

$('signupForm')?.addEventListener('submit', handleSignup);

// Logout

$('logoutBtn')?.addEventListener('click', () => {
  logout();
});

// Navigation

document.querySelectorAll('.nav-item').forEach((button) => {
  button.addEventListener('click', () => {
    showPage(button.dataset.page);
  });
});

// Prediction buttons

document.querySelectorAll('.prediction-option').forEach((button) => {
  button.addEventListener('click', () => {
    submitPrediction(button.dataset.bucket);
  });
});

// Chat

$('chatForm')?.addEventListener('submit', sendChatMessage);

// Ask AI

$('askForm')?.addEventListener('submit', (event) => {
  event.preventDefault();

  askMatch($('askInput').value);
});

// AI suggestion chips

document.querySelectorAll('.suggestion-chip').forEach((button) => {
  button.addEventListener('click', () => {
    askMatch(button.dataset.question);
  });
});

// ======================================================
// 30. APPLICATION STARTUP AND ROUTE PROTECTION
// ======================================================

async function initializeApplication() {
  const currentPath = location.pathname.toLowerCase();

  const isLandingPage =
    currentPath === '/' || currentPath.endsWith('/index.html');

  const isFanPage = currentPath.endsWith('/fan.html');

  const isAdminPage = currentPath.endsWith('/admin.html');

  if (isLandingPage) {
    showLandingMessage(getLandingMessage());
  }

  // Admin route protection.
  if (isAdminPage) {
    if (!token || !currentUser || currentUser.role !== 'admin') {
      localStorage.removeItem('krikbuzz_token');
      localStorage.removeItem('krikbuzz_user');

      sessionStorage.removeItem('krikbuzz_token');
      sessionStorage.removeItem('krikbuzz_user');

      location.replace('/index.html?error=admin');
      return;
    }

    // Admin dashboard handles its own interface.
    return;
  }

  // Fan route protection.
  if (isFanPage) {
    if (!token || !currentUser || currentUser.role !== 'fan') {
      location.replace('/index.html?error=login');
      return;
    }

    setupVoiceInput();

    await openApplication();

    return;
  }

  // Landing page: redirect logged-in users.
  if (isLandingPage && token && currentUser) {
    if (currentUser.role === 'admin') {
      location.replace('/admin.html');
      return;
    }

    if (currentUser.role === 'fan') {
      location.replace('/fan.html');
      return;
    }
  }

  if (isLandingPage) {
    closeAuthPanel();
  }
}

document.addEventListener('DOMContentLoaded', initializeApplication);

// ======================================================
// END OF KRIKBUZZ LIVE FRONTEND
// ======================================================
