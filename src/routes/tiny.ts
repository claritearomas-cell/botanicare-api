import { Router } from 'express';
import { pool } from '../db';
import { authMiddleware, adminMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

const TINY_AUTH_URL = 'https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/auth';
const TINY_TOKEN_URL = 'https://accounts.tiny.com.br/realms/tiny/protocol/openid-connect/token';

// GET /api/integrations/tiny/auth-url - Generate OAuth URL
router.get('/auth-url', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  const clientId = process.env.TINY_CLIENT_ID;
  const redirectUri = process.env.TINY_REDIRECT_URI;

  if (!clientId || !redirectUri) {
    return res.status(500).json({ error: 'Credenciais do Tiny não configuradas.' });
  }

  const state = Buffer.from(JSON.stringify({ userId: req.user!.id, ts: Date.now() })).toString('base64');

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'openid',
    response_type: 'code',
    state,
  });

  const url = `${TINY_AUTH_URL}?${params.toString()}`;
  return res.json({ url });
});

// POST /api/integrations/tiny/callback - Exchange code for token
router.post('/callback', async (req, res) => {
  try {
    const { code, state } = req.body;

    if (!code) {
      return res.status(400).json({ error: 'Código de autorização não fornecido.' });
    }

    const clientId = process.env.TINY_CLIENT_ID;
    const clientSecret = process.env.TINY_CLIENT_SECRET;
    const redirectUri = process.env.TINY_REDIRECT_URI;

    if (!clientId || !clientSecret || !redirectUri) {
      return res.status(500).json({ error: 'Credenciais do Tiny não configuradas.' });
    }

    // Exchange code for tokens
    const tokenResponse = await fetch(TINY_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
      }).toString(),
    });

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok) {
      console.error('Tiny token error:', tokenData);
      return res.status(400).json({ error: 'Erro ao obter token do Tiny.', details: tokenData });
    }

    // Save tokens in DB
    await pool.query(`
      CREATE TABLE IF NOT EXISTS integrations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        provider VARCHAR(50) NOT NULL,
        access_token TEXT,
        refresh_token TEXT,
        token_type VARCHAR(50),
        expires_at TIMESTAMP,
        extra JSONB DEFAULT '{}',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Upsert
    const existing = await pool.query("SELECT id FROM integrations WHERE provider = 'tiny'");
    const expiresAt = new Date(Date.now() + (tokenData.expires_in || 3600) * 1000);

    if (existing.rows.length > 0) {
      await pool.query(
        `UPDATE integrations SET access_token = $1, refresh_token = $2, token_type = $3, expires_at = $4, extra = $5, updated_at = NOW() WHERE provider = 'tiny'`,
        [tokenData.access_token, tokenData.refresh_token, tokenData.token_type, expiresAt, JSON.stringify(tokenData)]
      );
    } else {
      await pool.query(
        `INSERT INTO integrations (provider, access_token, refresh_token, token_type, expires_at, extra) VALUES ('tiny', $1, $2, $3, $4, $5)`,
        [tokenData.access_token, tokenData.refresh_token, tokenData.token_type, expiresAt, JSON.stringify(tokenData)]
      );
    }

    console.log('Tiny OAuth tokens saved successfully.');
    return res.json({ status: 'ok', message: 'Integração com Tiny realizada com sucesso.' });
  } catch (error) {
    console.error('Tiny callback error:', error);
    return res.status(500).json({ error: 'Erro ao processar callback do Tiny.' });
  }
});

// GET /api/integrations/tiny/status - Check connection status
router.get('/status', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT access_token, refresh_token, expires_at, updated_at FROM integrations WHERE provider = 'tiny'"
    );

    if (result.rows.length === 0) {
      return res.json({ connected: false });
    }

    const row = result.rows[0];
    const expired = new Date(row.expires_at) < new Date();

    return res.json({
      connected: true,
      expired,
      expiresAt: row.expires_at,
      updatedAt: row.updated_at,
      hasRefreshToken: !!row.refresh_token,
    });
  } catch (error) {
    console.error('Tiny status error:', error);
    return res.json({ connected: false });
  }
});

// POST /api/integrations/tiny/refresh - Refresh token
router.post('/refresh', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT refresh_token FROM integrations WHERE provider = 'tiny'"
    );

    if (result.rows.length === 0 || !result.rows[0].refresh_token) {
      return res.status(400).json({ error: 'Nenhum refresh token disponível. Reconecte o Tiny.' });
    }

    const clientId = process.env.TINY_CLIENT_ID;
    const clientSecret = process.env.TINY_CLIENT_SECRET;

    const tokenResponse = await fetch(TINY_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: result.rows[0].refresh_token,
        client_id: clientId!,
        client_secret: clientSecret!,
      }).toString(),
    });

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok) {
      console.error('Tiny refresh error:', tokenData);
      return res.status(400).json({ error: 'Erro ao renovar token. Reconecte o Tiny.' });
    }

    const expiresAt = new Date(Date.now() + (tokenData.expires_in || 3600) * 1000);
    await pool.query(
      `UPDATE integrations SET access_token = $1, refresh_token = $2, expires_at = $3, extra = $4, updated_at = NOW() WHERE provider = 'tiny'`,
      [tokenData.access_token, tokenData.refresh_token || result.rows[0].refresh_token, expiresAt, JSON.stringify(tokenData)]
    );

    return res.json({ status: 'ok', message: 'Token renovado com sucesso.' });
  } catch (error) {
    console.error('Tiny refresh error:', error);
    return res.status(500).json({ error: 'Erro ao renovar token.' });
  }
});

// POST /api/integrations/tiny/disconnect - Remove integration
router.post('/disconnect', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    await pool.query("DELETE FROM integrations WHERE provider = 'tiny'");
    return res.json({ message: 'Integração com Tiny removida.' });
  } catch (error) {
    console.error('Tiny disconnect error:', error);
    return res.status(500).json({ error: 'Erro ao desconectar.' });
  }
});

export default router;
