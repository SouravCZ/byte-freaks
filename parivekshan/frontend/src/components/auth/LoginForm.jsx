import React, { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useRole } from '../../lib/roleContext'

export default function LoginForm({ onSuccess }) {
  const navigate = useNavigate()
  const { login } = useRole()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const session = await login(email.trim(), password)
      if (onSuccess) onSuccess(session.role)
      else navigate('/dashboard')
    } catch (err) {
      setError(err.message || 'Sign-in failed')
    } finally {
      setBusy(false)
    }
  }

  const inputCls =
    'w-full px-3.5 py-2.5 rounded-lg border border-border-strong bg-surface-container-low text-[14px] text-text-primary placeholder:text-text-muted transition focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary'

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {error && (
        <div role="alert" className="rounded-lg border border-error/30 bg-risk-critical-bg px-3.5 py-2.5 text-[13px] text-error">
          {error}
        </div>
      )}
      <div>
        <label htmlFor="signin-email" className="block text-[13px] font-medium text-text-secondary mb-1.5">
          Email
        </label>
        <input
          id="signin-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@parivekshan.gov.in"
          className={inputCls}
          autoComplete="username"
          required
        />
      </div>

      <div>
        <label htmlFor="signin-password" className="block text-[13px] font-medium text-text-secondary mb-1.5">
          Password
        </label>
        <input
          id="signin-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Enter your password"
          className={inputCls}
          autoComplete="current-password"
          required
        />
      </div>

      <button
        type="submit"
        disabled={busy}
        className="w-full py-3 rounded-full bg-[#0F2C59] text-[#bef264] text-[14px] font-bold tracking-[0.02em] hover:bg-[#111625] active:scale-[0.99] transition-all shadow-card disabled:opacity-60"
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  )
}
