# Krikbuzz Live – System Architecture

## 1. Overview

Krikbuzz Live is a real-time cricket match platform with separate Fan and Admin interfaces. It provides live match updates, predictions, leaderboard, chat and AI-powered match assistance.

## 2. Technology Stack

- Frontend: HTML, CSS and JavaScript
- Backend: Node.js and Express.js
- Real-time communication: WebSocket and Socket.IO
- Authentication: JWT and bcrypt
- AI integration: Groq API
- Hosting: Render
- Version control: GitHub

## 3. System Architecture

```text
                  FAN / ADMIN USERS
                         |
                         v
                 Web Frontend
                         |
                         v
                Node.js / Express
                         |
          +--------------+--------------+
          |              |              |
          v              v              v
     Authentication   Match APIs    Chat APIs
          |              |              |
          v              v              v
       JWT /         Match Data      Moderation
       bcrypt           |              |
                        v              |
                  Live Simulator       |
                        |              |
                        +-------+------+
                                |
                                v
                       Socket.IO / WebSocket
                                |
                                v
                         Connected Fans

                  Groq AI Integration
                         |
               +---------+---------+
               |                   |
          Commentary           Ask Match AI
```

## 4. Main Modules

### Authentication
Provides Fan registration, login and role-based Admin access.

### Live Match Engine
Maintains ball-by-ball match information, scores, wickets, overs and run rate.

### Real-Time Updates
Broadcasts match updates to connected clients.

### Prediction System
Allows fans to predict next-over run buckets and view leaderboard results.

### Fan Chat
Supports match discussion with rate limiting and AI moderation.

### AI Services
Generates ball commentary and answers questions using available match information.

## 5. Data and API Design

The Express backend exposes APIs for authentication, match information, predictions, leaderboard, chat and AI assistance.

Match and user information are maintained by the backend. Real-time updates are distributed to connected clients using WebSocket communication.

## 6. Deployment

The application is hosted on Render and the source code is maintained in GitHub.

Live URL: https://krikbuzz-live-v7f5.onrender.com/

Repository: https://github.com/mythili-L/Krikbuzz-live

## 7. Future Improvements

- Persistent database integration.
- Redis-based real-time scaling.
- Improved AI moderation and reliability.
- Push notifications and offline PWA support.
- Enhanced monitoring and automated testing.
