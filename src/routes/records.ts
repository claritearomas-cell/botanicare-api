import { Router } from 'express';
import { pool } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

// GET /api/records/:module - List records for a module
router.get('/:module', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { module } = req.params;
    const { search, status, date_start, date_end, page = '1', limit = '50' } = req.query;

    let query = 'SELECT * FROM records WHERE module = $1';
    const params: any[] = [module];
    let paramIndex = 2;

    if (search) {
      query += ` AND data::text ILIKE $${paramIndex}`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    if (status) {
      query += ` AND data->>'status' = $${paramIndex}`;
      params.push(status);
      paramIndex++;
    }

    if (date_start) {
      query += ` AND created_at >= $${paramIndex}`;
      params.push(date_start);
      paramIndex++;
    }

    if (date_end) {
      query += ` AND created_at <= $${paramIndex}::timestamp + INTERVAL '1 day'`;
      params.push(date_end);
      paramIndex++;
    }

    // Count total
    const countResult = await pool.query(
      query.replace('SELECT *', 'SELECT COUNT(*)'),
      params
    );
    const total = parseInt(countResult.rows[0].count);

    // Add ordering and pagination
    const pageNum = parseInt(page as string) || 1;
    const limitNum = parseInt(limit as string) || 50;
    const offset = (pageNum - 1) * limitNum;

    query += ` ORDER BY created_at DESC LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
    params.push(limitNum, offset);

    const result = await pool.query(query, params);

    // Transform: merge data JSON with record metadata
    const records = result.rows.map((row) => ({
      ...row.data,
      _id: row.id,
      _createdBy: row.created_by,
      _updatedBy: row.updated_by,
      _dbCreatedAt: row.created_at,
      _dbUpdatedAt: row.updated_at,
    }));

    return res.json({
      records,
      total,
      page: pageNum,
      totalPages: Math.ceil(total / limitNum),
    });
  } catch (error) {
    console.error('List records error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// GET /api/records/:module/:id - Get single record
router.get('/:module/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM records WHERE module = $1 AND id = $2',
      [req.params.module, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro não encontrado.' });
    }
    const row = result.rows[0];
    return res.json({
      record: {
        ...row.data,
        _id: row.id,
        _createdBy: row.created_by,
        _updatedBy: row.updated_by,
      },
    });
  } catch (error) {
    console.error('Get record error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// POST /api/records/:module - Create record
router.post('/:module', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { module } = req.params;
    const data = req.body;

    const result = await pool.query(
      'INSERT INTO records (module, data, created_by, updated_by) VALUES ($1, $2, $3, $3) RETURNING *',
      [module, JSON.stringify(data), req.user!.id]
    );

    const row = result.rows[0];
    return res.status(201).json({
      record: {
        ...row.data,
        _id: row.id,
        _createdBy: row.created_by,
      },
    });
  } catch (error) {
    console.error('Create record error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// PUT /api/records/:module/:id - Update record
router.put('/:module/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const data = req.body;

    const result = await pool.query(
      'UPDATE records SET data = $1, updated_by = $2, updated_at = NOW() WHERE module = $3 AND id = $4 RETURNING *',
      [JSON.stringify(data), req.user!.id, req.params.module, req.params.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro não encontrado.' });
    }

    const row = result.rows[0];
    return res.json({
      record: {
        ...row.data,
        _id: row.id,
        _updatedBy: row.updated_by,
      },
    });
  } catch (error) {
    console.error('Update record error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// DELETE /api/records/:module/:id - Delete record
router.delete('/:module/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      'DELETE FROM records WHERE module = $1 AND id = $2 RETURNING id',
      [req.params.module, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro não encontrado.' });
    }
    return res.json({ message: 'Registro excluído.' });
  } catch (error) {
    console.error('Delete record error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

export default router;
