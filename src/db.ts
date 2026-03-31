import { Pool } from 'pg';
import dotenv from 'dotenv';
dotenv.config();

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role VARCHAR(50) DEFAULT 'user',
        active BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS invite_tokens (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email VARCHAR(255) NOT NULL,
        token VARCHAR(255) UNIQUE NOT NULL,
        invited_by UUID REFERENCES users(id),
        role VARCHAR(50) DEFAULT 'user',
        used BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW(),
        expires_at TIMESTAMP DEFAULT NOW() + INTERVAL '7 days'
      );

      CREATE TABLE IF NOT EXISTS records (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        module VARCHAR(100) NOT NULL,
        data JSONB NOT NULL DEFAULT '{}',
        created_by UUID REFERENCES users(id),
        updated_by UUID REFERENCES users(id),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_records_module ON records(module);
      CREATE INDEX IF NOT EXISTS idx_records_created_at ON records(created_at DESC);

      CREATE TABLE IF NOT EXISTS tiny_cache (
        id SERIAL PRIMARY KEY,
        cache_type VARCHAR(50) NOT NULL,
        tiny_id VARCHAR(50),
        data JSONB NOT NULL DEFAULT '{}',
        synced_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(cache_type, tiny_id)
      );

      CREATE TABLE IF NOT EXISTS tiny_sync_log (
        id SERIAL PRIMARY KEY,
        cache_type VARCHAR(50) NOT NULL,
        status VARCHAR(20) DEFAULT 'running',
        total_items INTEGER DEFAULT 0,
        error_message TEXT,
        started_at TIMESTAMP DEFAULT NOW(),
        finished_at TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_tiny_cache_type ON tiny_cache(cache_type);
      CREATE INDEX IF NOT EXISTS idx_tiny_cache_synced ON tiny_cache(synced_at DESC);
    `);
    console.log('Database tables initialized.');
  } finally {
    client.release();
  }
}
