import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { query } from '../db.js'
import { checkPassword, signToken } from '../middleware/auth.js'
import { validateLogin } from '../middleware/validate.js'

const router = Router()

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts, try again later' },
})

router.post('/login', loginLimiter, validateLogin, async (req, res) => {
  const email = String(req.body.email).trim().toLowerCase()
  const password = String(req.body.password)
  try {
    const { rows } = await query(
      'SELECT id, email, role, district, is_active, password_hash FROM users WHERE lower(email) = $1',
      [email]
    )
    const user = rows[0]
    if (!user || !user.is_active || !(await checkPassword(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials' })
    }
    if (!['admin', 'district_magistrate', 'viewer'].includes(user.role)) {
      return res.status(403).json({ error: 'Account role is not authorized for API access' })
    }
    const token = signToken(user)
    return res.json({
      token,
      user: { id: user.id, email: user.email, role: user.role, district: user.district || null },
    })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

export default router
