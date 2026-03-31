import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import nodemailer from 'nodemailer';
import { pool } from '../db';
import { authMiddleware, adminMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();

// GET /api/users - List all users (admin only)
router.get('/', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name, email, role, active, created_at FROM users ORDER BY created_at DESC'
    );
    return res.json({ users: result.rows });
  } catch (error) {
    console.error('List users error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// POST /api/users/invite - Send invite (admin only)
router.post('/invite', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    const { email, role = 'user' } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email é obrigatório.' });
    }

    // Check if already registered
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email.toLowerCase().trim()]);
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Este email já está cadastrado no sistema.' });
    }

    // Check if there's a pending invite
    const pendingInvite = await pool.query(
      'SELECT id FROM invite_tokens WHERE email = $1 AND used = false AND expires_at > NOW()',
      [email.toLowerCase().trim()]
    );
    if (pendingInvite.rows.length > 0) {
      return res.status(400).json({ error: 'Já existe um convite pendente para este email.' });
    }

    const token = uuidv4();
    await pool.query(
      'INSERT INTO invite_tokens (email, token, invited_by, role) VALUES ($1, $2, $3, $4)',
      [email.toLowerCase().trim(), token, req.user!.id, role]
    );

    const inviteUrl = `${process.env.FRONTEND_URL || 'https://botanicare.tech'}/registro?token=${token}`;

    // Try to send email
    let emailSent = false;
    if (process.env.SMTP_HOST && process.env.SMTP_USER) {
      try {
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: parseInt(process.env.SMTP_PORT || '587'),
          secure: false,
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
          },
        });

        await transporter.sendMail({
          from: process.env.SMTP_FROM || 'noreply@botanicare.tech',
          to: email,
          subject: 'Convite - BOTANICARE Sistema de Automação',
          html: `
            <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
              <div style="background-color: #283120; padding: 24px; text-align: center;">
                <h1 style="color: #E9F4B2; margin: 0;">BOTANICARE</h1>
                <p style="color: #c5d4b8; margin: 8px 0 0;">Sistema de Automação de Processos</p>
              </div>
              <div style="padding: 32px 24px; background: #f7f8f3;">
                <p style="color: #1a2116;">Você foi convidado para acessar o sistema BOTANICARE.</p>
                <p style="color: #5a6654;">Clique no botão abaixo para criar sua conta:</p>
                <div style="text-align: center; margin: 24px 0;">
                  <a href="${inviteUrl}" style="background-color: #283120; color: #E9F4B2; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: bold; display: inline-block;">Criar Minha Conta</a>
                </div>
                <p style="color: #8a9482; font-size: 13px;">Este convite expira em 7 dias.</p>
                <p style="color: #8a9482; font-size: 12px;">Se o botão não funcionar, copie e cole este link: ${inviteUrl}</p>
              </div>
            </div>
          `,
        });
        emailSent = true;
      } catch (emailError) {
        console.error('Email sending failed:', emailError);
      }
    }

    return res.status(201).json({
      message: emailSent
        ? 'Convite enviado por email.'
        : 'Convite criado. Envie o link manualmente.',
      inviteUrl,
      emailSent,
    });
  } catch (error) {
    console.error('Invite error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// GET /api/users/invites - List pending invites (admin only)
router.get('/invites', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      `SELECT it.id, it.email, it.role, it.used, it.created_at, it.expires_at, u.name as invited_by_name
       FROM invite_tokens it
       LEFT JOIN users u ON it.invited_by = u.id
       ORDER BY it.created_at DESC`
    );
    return res.json({ invites: result.rows });
  } catch (error) {
    console.error('List invites error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// DELETE /api/users/invites/:id - Cancel invite (admin only)
router.delete('/invites/:id', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    await pool.query('DELETE FROM invite_tokens WHERE id = $1', [req.params.id]);
    return res.json({ message: 'Convite cancelado.' });
  } catch (error) {
    console.error('Delete invite error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

// PATCH /api/users/:id/toggle - Activate/deactivate user (admin only)
router.patch('/:id/toggle', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      'UPDATE users SET active = NOT active, updated_at = NOW() WHERE id = $1 RETURNING id, name, email, active',
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Usuário não encontrado.' });
    }
    return res.json({ user: result.rows[0] });
  } catch (error) {
    console.error('Toggle user error:', error);
    return res.status(500).json({ error: 'Erro interno do servidor.' });
  }
});

export default router;
