'use strict';

require('dotenv').config();

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const { PORT } = require('./src/config/constants');
const { getDbStatus } = require('./src/services/firebase');
const { isSolapiConfigured } = require('./src/services/solapi');
const createAuthRouter = require('./src/routes/authRoutes');
const createTournamentRouter = require('./src/routes/tournamentRoutes');
const { createChallengeRouter } = require('./src/routes/challengeRoutes');
const createAdminRouter = require('./src/routes/adminRoutes');
const createBoardRouter = require('./src/routes/boardRoutes');
const { attachGameHandlers } = require('./src/game/roomManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 20000,
  pingTimeout: 25000,
});

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// 숨겨진 관리자 페이지 (/adin.html 및 /admin.html 별칭)
app.get('/admin.html', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'adin.html'));
});

// 토너먼트 참가 신청 공유 링크 (/tournament -> /?tab=tournament)
app.get('/tournament', (_req, res) => {
  res.redirect('/?tab=tournament');
});

app.get('/health', (_req, res) => {
  res.status(200).json({
    ok: true,
    db: getDbStatus(),
    solapiConfigured: isSolapiConfigured(),
  });
});

// Socket.IO Rummikub Multiplayer & AI Engine
const gameManager = attachGameHandlers(io);

// API Routes
app.use('/api/auth', createAuthRouter());
app.use('/api/tournament', createTournamentRouter(io, gameManager));
app.use('/api/challenge', createChallengeRouter());
app.use('/api/admin', createAdminRouter(io, gameManager));
app.use('/api/board', createBoardRouter(io));

server.listen(PORT, '0.0.0.0', () => {
  const dbStatus = getDbStatus();
  console.log(`The Original Rummikub Multiplayer Server listening on port ${PORT}`);
  console.log(`  - DB Mode: ${dbStatus.mode} (Firebase: ${dbStatus.isFirebaseConnected})`);
  console.log(`  - Solapi SMS: ${isSolapiConfigured() ? 'Configured' : 'DEV MOCK MODE'}`);
});
