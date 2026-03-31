import { Router } from 'express';
import { pool } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { syncProdutos } from '../services/tiny-sync';

const router = Router();

// GET /api/tiny/produtos - Serve from cache
router.get('/produtos', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT data FROM tiny_cache WHERE cache_type = 'produto' ORDER BY (data->>'descricao')::text ASC"
    );

    const itens = result.rows.map((r: any) => r.data);
    return res.json({ itens, fromCache: true, total: itens.length });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/tiny/produtos/sync-status - Check last sync
router.get('/produtos/sync-status', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const log = await pool.query(
      "SELECT * FROM tiny_sync_log WHERE cache_type = 'produtos' ORDER BY started_at DESC LIMIT 1"
    );
    const count = await pool.query("SELECT COUNT(*) FROM tiny_cache WHERE cache_type = 'produto'");
    return res.json({
      lastSync: log.rows[0] || null,
      cachedCount: parseInt(count.rows[0].count),
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/tiny/produtos/:id - Serve from cache, fallback to live
router.get('/produtos/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT data FROM tiny_cache WHERE cache_type = 'produto' AND tiny_id = $1",
      [req.params.id]
    );
    if (result.rows.length > 0) {
      return res.json(result.rows[0].data);
    }

    // Fallback: fetch live
    const token = await pool.query("SELECT access_token FROM integrations WHERE provider = 'tiny'");
    if (token.rows.length === 0) return res.status(404).json({ error: 'Produto não encontrado.' });

    const r = await fetch(`https://api.tiny.com.br/public-api/v3/produtos/${req.params.id}`, {
      headers: { 'Authorization': `Bearer ${token.rows[0].access_token}` },
    });
    if (!r.ok) return res.status(404).json({ error: 'Produto não encontrado.' });
    const data = await r.json();
    return res.json(data);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST /api/tiny/produtos/sync - Trigger manual sync
router.post('/produtos/sync', authMiddleware, async (req: AuthRequest, res) => {
  try {
    res.json({ message: 'Sincronização iniciada em background.' });
    syncProdutos().catch((err: any) => console.error('[SYNC] Produtos background error:', err.message));
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
