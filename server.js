import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { env, corsOriginHandler } from './config/env.js';
import { connectDB } from './config/db.js';
import { initBrevo, isBrevoDemoKey } from './config/brevo.js';
import { initSocket } from './services/socketService.js';
import { uploadsDir } from './middleware/upload.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';

import authRoutes from './routes/authRoutes.js';
import hodRoutes from './routes/hodRoutes.js';
import coordinatorRoutes from './routes/coordinatorRoutes.js';
import teacherRoutes from './routes/teacherRoutes.js';
import studentRoutes from './routes/studentRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import publicRoutes from './routes/publicRoutes.js';

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app);

// Security & Core Middleware
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(
  cors({
    origin: corsOriginHandler,
    credentials: true,
  })
);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

// Serve uploaded attachments safely (only non-certificate files, certificates go via authorized route)
app.use('/uploads', express.static(uploadsDir));

// Health Check
app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    service: 'Smart No-Dues Management System API',
    timestamp: new Date().toISOString(),
  });
});

// Global API Rate Limiter
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 400,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests from this IP. Please try again shortly.',
  },
});
app.use('/api', apiLimiter);

// Modular REST API Routes
app.use('/api/auth', authRoutes);
app.use('/api/hod', hodRoutes);
app.use('/api/coordinator', coordinatorRoutes);
app.use('/api/teacher', teacherRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/public', publicRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

const startServer = async () => {
  await connectDB();
  if (env.emailEnabled && env.emailProvider === 'brevo') {
    const brevo = initBrevo();
    if (brevo && !isBrevoDemoKey()) {
      console.log('Brevo email client initialized');
    } else {
      console.log('Brevo initialized with demo key placeholder (update BREVO_API_KEY in .env)');
    }
  }
  initSocket(server);
  server.listen(env.port, () => {
    console.log(`Server running in ${env.nodeEnv} mode on http://localhost:${env.port}`);
  });
};

startServer();

export { app, server };
