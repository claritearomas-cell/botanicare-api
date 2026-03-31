import { Router } from 'express';
import { pool } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { syncNotas } from '../services/tiny-sync';

const router = Router();

// GET /api/tiny/notas - Serve from cache
router.get('/notas', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT data FROM tiny_cache WHERE cache_type = 'nota' ORDER BY (data->>'dataEmissao')::text DESC"
    );

    const itens = result.rows.map((r: any) => r.data);
    return res.json({ itens, fromCache: true, total: itens.length });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/tiny/notas/:id - Serve single nota from cache
router.get('/notas/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT data FROM tiny_cache WHERE cache_type = 'nota' AND tiny_id = $1",
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Nota não encontrada no cache.' });
    }
    return res.json(result.rows[0].data);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/tiny/notas/:id/itens - Get items from cached nota
router.get('/notas/:id/itens', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT data FROM tiny_cache WHERE cache_type = 'nota' AND tiny_id = $1",
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Nota não encontrada no cache.' });
    }
    const nfData = result.rows[0].data;
    const itens = (nfData._items || []).map((item: any) => ({
      ...item,
      nfId: nfData.id,
      nfNumero: nfData.numero,
      nfSerie: nfData.serie,
      nfData: nfData.dataEmissao,
      nfChave: nfData.chaveAcesso,
      fornecedor: nfData.cliente?.nome || nfData.cliente?.fantasia || '',
      cnpj: nfData.cliente?.cpfCnpj || '',
    }));
    return res.json({ itens });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/tiny/notas/:id/xml - Fetch live from Tiny (not cached)
router.get('/notas/:id/xml', authMiddleware, async (req: AuthRequest, res) => {
  try {
    // This one still needs live fetch since XML is large and rarely needed
    const { getTinyTokenFn } = await import('../services/tiny-sync');
    const token = await pool.query("SELECT access_token FROM integrations WHERE provider = 'tiny'");
    if (token.rows.length === 0) return res.status(500).json({ error: 'Tiny não conectado.' });

    const r = await fetch(`https://api.tiny.com.br/public-api/v3/notas/${req.params.id}/xml`, {
      headers: { 'Authorization': `Bearer ${token.rows[0].access_token}` },
    });
    const data = await r.json();
    return res.json(data);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/tiny/notas/:id/link - Fetch live from Tiny
router.get('/notas/:id/link', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const token = await pool.query("SELECT access_token FROM integrations WHERE provider = 'tiny'");
    if (token.rows.length === 0) return res.status(500).json({ error: 'Tiny não conectado.' });

    const r = await fetch(`https://api.tiny.com.br/public-api/v3/notas/${req.params.id}/link`, {
      headers: { 'Authorization': `Bearer ${token.rows[0].access_token}` },
    });
    const data = await r.json();
    return res.json(data);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// GET /api/tiny/notas-importadas - Get imported items from localStorage records
router.get('/notas-importadas', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "SELECT data->>'nfImportId' as import_id FROM records WHERE module = 'botanicare_materia_prima' AND data->>'nfImportId' IS NOT NULL"
    );
    const importedIds = result.rows.map((r: any) => r.import_id).filter(Boolean);
    const nfCounts: Record<string, number> = {};
    for (const id of importedIds) {
      const nfId = id.split('_')[0];
      nfCounts[nfId] = (nfCounts[nfId] || 0) + 1;
    }
    return res.json({ importedIds, nfImportCounts: nfCounts });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// POST /api/tiny/notas/sync - Trigger manual sync (async - returns immediately)
router.post('/notas/sync', authMiddleware, async (req: AuthRequest, res) => {
  // Return immediately, sync runs in background
  res.json({ message: 'Sincronização iniciada em background.' });
  syncNotas().catch((err: any) => console.error('[SYNC] Notas background error:', err.message));
});

// GET /api/tiny/notas/sync-status - Check last sync
router.get('/notas/sync-status', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const log = await pool.query(
      "SELECT * FROM tiny_sync_log WHERE cache_type = 'notas' ORDER BY started_at DESC LIMIT 1"
    );
    const count = await pool.query("SELECT COUNT(*) FROM tiny_cache WHERE cache_type = 'nota'");
    return res.json({
      lastSync: log.rows[0] || null,
      cachedCount: parseInt(count.rows[0].count),
    });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
