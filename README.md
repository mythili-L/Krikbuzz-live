# 🏏 Krikbuzz Live

**A real-time cricket match centre with AI-powered commentary, match predictions, and fan interaction.**

Krikbuzz Live is a web application designed to provide fans with a live cricket match experience. It combines a live scoreboard, ball-by-ball updates, fan predictions, real-time chat, and AI-assisted match commentary.

## 🚀 Features

### 1. Authentication and Roles
- Fan and Admin user roles.
- User registration and login.
- Password hashing using bcrypt.
- JWT-based authentication.
- Admin-only operations protected by role-based middleware.

### 2. Live Cricket Scoreboard
- Live match scoreboard.
- Ball-by-ball delivery records.
- Runs, wickets, overs, and run rate.
- Legal deliveries are used to calculate overs.
- Sequential ball identifiers for tracking updates.

### 3. Real-Time Updates
- Socket.IO-based communication.
- WebSocket support.
- Match-specific live event rooms.
- Reconnection and missed-ball replay support.

### 4. Match Predictions
- Fans can submit predictions for upcoming overs.
- Prediction records are associated with users and matches.
- Prediction points and leaderboard functionality.

### 5. Fan Chat
- Real-time match chat.
- Message rate limiting.
- AI-assisted message moderation with fallback checks.

### 6. AI Integration
- AI-generated ball-by-ball commentary.
- Match-related question answering using stored match information.
- Groq API integration.

### 7. Admin Dashboard
- Monitor the match scoreboard.
- View registered users.
- Monitor chat messages.
- Delete chat messages.
- Manually simulate a delivery.

## 🛠️ Technology Stack

| Component | Technology |
|---|---|
| Frontend | HTML, CSS, JavaScript |
| Styling | Tailwind CSS |
| Backend | Node.js |
| Server framework | Express.js |
| Real-time communication | Socket.IO, WebSocket |
| Authentication | JWT |
| Password security | bcryptjs |
| AI integration | Groq API |
| Data storage | JSON files |
| Environment configuration | dotenv |

## 📁 Project Structure

```text
krikbuzz-live/
│
├── server.js
├── package.json
├── README.md
│
├── data/
│   ├── users.json
│   ├── matches.json
│   ├── balls.json
│   ├── predictions.json
│   └── chat.json
│
└── public/
    ├── index.html
    ├── app.js
    ├── fan.html
    └── admin.html
```

## ⚙️ Installation and Setup

### Prerequisites

- Node.js 20 or later
- npm
- A web browser

### Step 1: Clone the repository

```bash
git clone YOUR_GITHUB_REPOSITORY_URL
cd krikbuzz-live
```

### Step 2: Install dependencies

```bash
npm install
```

### Step 3: Configure environment variables

Create a `.env` file in the project root.

```env
PORT=3000
JWT_SECRET=replace_with_a_long_random_secret
GROQ_API_KEY=your_groq_api_key
GROQ_MODEL=llama-3.3-70b-versatile
```

Keep your `.env` file private. Never upload API keys or production secrets to GitHub.

### Step 4: Start the application

For normal execution:

```bash
npm start
```

For development:

```bash
npm run dev
```

### Step 5: Open the application

```text
http://localhost:3000
```

## 🔐 Demo Accounts

The current backend initializes demonstration accounts:

| Role | Email | Password |
|---|---|---|
| Admin | admin@krikbuzz.com | Admin@2026 |
| Fan | fan@krikbuzz.com | Fan@2026 |

**Important:** These are development/demo credentials. Change or disable them before public production use.

## 🔌 API Overview

The backend exposes endpoints for:

- Health checks: `/api/health`
- Authentication: `/api/auth/signup`, `/api/auth/login`
- Match information and ball history: `/api/matches`
- Match simulation: `/api/matches/:id/simulate`
- Admin user management: `/api/admin/users`
- Admin chat management: `/api/admin/chat`

The Socket.IO client endpoint is served at:

```text
/socket.io/socket.io.js
```

## 🤖 AI Configuration

Krikbuzz Live uses the Groq API for AI-powered functionality.

To enable AI features:

1. Obtain a Groq API key.
2. Add it to the `.env` file as `GROQ_API_KEY`.
3. Restart the backend server.

AI features depend on API availability and correct configuration.

## 💾 Data Storage

The current implementation stores application data in JSON files inside the `data/` directory.

This is suitable for a local demonstration, but it is not a robust multi-instance production database. A persistent database should be configured before scaling the application.

## 📌 Project Status

Krikbuzz Live is under development.

The application includes authentication, match simulation, real-time communication, predictions, chat, AI integration, and an administrator interface. Individual features and production deployment still require end-to-end testing.

## 🔮 Future Improvements

- Persistent database integration.
- Redis-based real-time scaling.
- Improved prediction scoring and leaderboard.
- Push notifications.
- Offline Progressive Web App support.
- Voice-based match assistant.
- Improved monitoring and error handling.

## 👨‍💻 Project

**Project Name:** Krikbuzz Live

**Category:** Real-Time Web Application / AI-Powered Sports Technology

**Purpose:** To create an interactive cricket experience with live match information, AI assistance, and fan engagement.
