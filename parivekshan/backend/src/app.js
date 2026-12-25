import express from 'express'
import cors from 'cors'
import apiRouter from './routes/api.js'
import mlRouter from './routes/ml.js'
import authRouter from './routes/auth.js'

const app = express()

const allowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

if (allowedOrigins.length) {
  app.use(cors({ origin: allowedOrigins }))
}

app.use(express.json())

app.use('/api/auth', authRouter)
app.use('/api', apiRouter)
app.use('/api/ml', mlRouter)

app.get('/', (_req, res) => {
  res.json({ name: 'Parivekshan AI API', status: 'running' })
})

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

export default app
