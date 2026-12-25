import 'dotenv/config'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'

const JWT_SECRET = process.env.JWT_SECRET
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '8h'
const ALL_ROLES = ['admin', 'district_magistrate', 'viewer']

export function getJwtSecret() {
  if (!JWT_SECRET) {
    throw new Error('JWT_SECRET must be set in backend/.env')
  }
  return JWT_SECRET
}

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role, district: user.district || null },
    getJwtSecret(),
    { expiresIn: JWT_EXPIRES_IN }
  )
}

export function verifyToken(token) {
  return jwt.verify(token, getJwtSecret())
}

export async function checkPassword(plain, hash) {
  if (!hash) return false
  return bcrypt.compare(plain, hash)
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  if (!match) {
    return res.status(401).json({ error: 'Authentication required' })
  }
  try {
    const payload = verifyToken(match[1])
    if (!ALL_ROLES.includes(payload.role)) {
      return res.status(401).json({ error: 'Invalid token role' })
    }
    req.user = payload
    next()
  } catch (_err) {
    return res.status(401).json({ error: 'Invalid or expired token' })
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' })
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' })
    }
    next()
  }
}

export function isDistrictScoped(user) {
  return user && user.role === 'district_magistrate'
}

export function districtScopeSql(user, nextParamIndex, blockAlias = 'b') {
  if (!isDistrictScoped(user)) return { clause: '', params: [] }
  return { clause: ` AND ${blockAlias}.district = $${nextParamIndex}`, params: [user.district] }
}
