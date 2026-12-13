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

app.get('/health', (_req, res) => {
  res.status(200).json({
    ok: true,
    db: getDbStatus(),
    solapiConfigured: isSolapiConfigured(),
  });
});

// API Routes
app.use('/api/auth', createAuthRouter());
app.use('/api/tournament', createTournamentRouter(io));

// Socket.IO Rummikub Multiplayer & AI Engine
attachGameHandlers(io);

server.listen(PORT, () => {
  const dbStatus = getDbStatus();
  console.log(`The Original Rummikub Multiplayer Server listening on port ${PORT}`);
  console.log(`  - DB Mode: ${dbStatus.mode} (Firebase: ${dbStatus.isFirebaseConnected})`);
  console.log(`  - Solapi SMS: ${isSolapiConfigured() ? 'Configured' : 'DEV MOCK MODE'}`);
});
