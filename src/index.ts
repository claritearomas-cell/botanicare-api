import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { initDB } from './db';
import authRoutes from './routes/auth';
import usersRoutes from './routes/users';
import recordsRoutes from './routes/records';
import tinyRoutes from './routes/tiny';
import tinyNotasRoutes from './routes/tiny-notas';
import tinyProdutosRoutes from './routes/tiny-produtos';
import { syncAll } from './services/tiny-sync';
import pdfParserRoutes from './routes/pdf-parser';

dotenv.config();

const app = express();
const PORT = parseInt(process.env.PORT || '3001');

app.use(cors({
  origin: process.env.FRONTEND_URL || 'https://botanicare.tech',
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/records', recordsRoutes);
app.use('/api/integrations/tiny', tinyRoutes);
app.use('/api/tiny', tinyNotasRoutes);
app.use('/api/tiny', tinyProdutosRoutes);
app.use('/api/pdf', pdfParserRoutes);

// Health check
app.get('/api/health', (_, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── Cron: schedule daily sync at 3AM ────────────────────────────────────────

function scheduleDailySync() {
  const now = new Date();
  const next3AM = new Date();
  next3AM.setHours(3, 0, 0, 0);
  if (next3AM <= now) next3AM.setDate(next3AM.getDate() + 1);

  const msUntil = next3AM.getTime() - now.getTime();
  console.log(`[CRON] Next sync scheduled in ${Math.round(msUntil / 60000)} minutes (${next3AM.toISOString()})`);

  setTimeout(() => {
    runDailySync();
    // Then repeat every 24h
    setInterval(runDailySync, 24 * 60 * 60 * 1000);
  }, msUntil);
}

async function runDailySync() {
  console.log(`[CRON] Running daily sync at ${new Date().toISOString()}`);
  try {
    await syncAll();
    console.log('[CRON] Daily sync completed.');
  } catch (error: any) {
    console.error('[CRON] Daily sync failed:', error.message);
  }
}

// Start
async function start() {
  await initDB();

  // Create default admin if none exists
  const { pool } = require('./db');
  const bcrypt = require('bcryptjs');
  const adminCheck = await pool.query("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
  if (adminCheck.rows.length === 0) {
    const hash = await bcrypt.hash('admin123', 12);
    await pool.query(
      "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4)",
      ['Administrador', 'admin@botanicare.tech', hash, 'admin']
    );
    console.log('Default admin created: admin@botanicare.tech / admin123');
  }

  app.listen(PORT, '127.0.0.1', () => {
    console.log(`BOTANICARE API running on port ${PORT}`);
    scheduleDailySync();
  });
}

start().catch(console.error);
