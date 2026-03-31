import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from '../db';
import { authMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email e senha são obrigatórios.' });
    }

    const result = await pool.query('SELECT * FROM users WHERE email = $1 AND active = true', [email.toLowerCase().trim()]);
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Email ou senha incorretos.' });
    }

    const user = result.rows[0];
    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Email ou senha incorretos.' });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, name: user.name, role: user.role },
      process.env.JWT_SECRET || 'secret',
      { expiresIn: '7d' }
    );

    return res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// GET /api/auth/me - Get current user
router.get('/me', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name, email, role, created_at FROM users WHERE id = $1',
      [req.user!.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Usuário não encontrado.' });
    }
    return res.json({ user: result.rows[0] });
  } catch (error) {
    console.error('Me error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// PUT /api/auth/profile - Update name and/or password
router.put('/profile', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { name, currentPassword, newPassword } = req.body;

    if (newPassword) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Senha atual é obrigatória para alterar a senha.' });
      }
      if (newPassword.length < 6) {
        return res.status(400).json({ error: 'A nova senha deve ter pelo menos 6 caracteres.' });
      }

      const userResult = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user!.id]);
      const valid = await bcrypt.compare(currentPassword, userResult.rows[0].password_hash);
      if (!valid) {
        return res.status(400).json({ error: 'Senha atual incorreta.' });
      }

      const newHash = await bcrypt.hash(newPassword, 12);
      await pool.query(
        'UPDATE users SET password_hash = $1, name = COALESCE($2, name), updated_at = NOW() WHERE id = $3',
        [newHash, name?.trim() || null, req.user!.id]
      );
    } else if (name) {
      await pool.query('UPDATE users SET name = $1, updated_at = NOW() WHERE id = $2', [name.trim(), req.user!.id]);
    } else {
      return res.status(400).json({ error: 'Nenhum dado para atualizar.' });
    }

    const updated = await pool.query('SELECT id, name, email, role FROM users WHERE id = $1', [req.user!.id]);
    return res.json({ user: updated.rows[0], message: 'Perfil atualizado com sucesso.' });
  } catch (error) {
    console.error('Profile update error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// POST /api/auth/register - Register via invite token
router.post('/register', async (req, res) => {
  try {
    const { token, name, password } = req.body;
    if (!token || !name || !password) {
      return res.status(400).json({ error: 'Token, nome e senha são obrigatórios.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'A senha deve ter pelo menos 6 caracteres.' });
    }

    // Validate invite token
    const inviteResult = await pool.query(
      'SELECT * FROM invite_tokens WHERE token = $1 AND used = false AND expires_at > NOW()',
      [token]
    );
    if (inviteResult.rows.length === 0) {
      return res.status(400).json({ error: 'Convite inválido ou expirado.' });
    }

    const invite = inviteResult.rows[0];

    // Check if email already registered
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [invite.email]);
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Este email já está cadastrado.' });
    }

    // Create user
    const passwordHash = await bcrypt.hash(password, 12);
    const userResult = await pool.query(
      'INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, name, email, role',
      [name.trim(), invite.email, passwordHash, invite.role || 'user']
    );

    // Mark invite as used
    await pool.query('UPDATE invite_tokens SET used = true WHERE id = $1', [invite.id]);

    const user = userResult.rows[0];
    const jwtToken = jwt.sign(
      { id: user.id, email: user.email, name: user.name, role: user.role },
      process.env.JWT_SECRET || 'secret',
      { expiresIn: '7d' }
    );

    return res.status(201).json({
      token: jwtToken,
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
    });
  } catch (error) {
    console.error('Register error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// GET /api/auth/invite/:token - Validate invite token
router.get('/invite/:token', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT email, role, expires_at FROM invite_tokens WHERE token = $1 AND used = false AND expires_at > NOW()',
      [req.params.token]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Convite inválido ou expirado.' });
    }
    return res.json({ invite: result.rows[0] });
  } catch (error) {
    console.error('Invite check error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

export default router;
