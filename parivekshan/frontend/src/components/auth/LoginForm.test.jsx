import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { RoleProvider } from '../../lib/roleContext'
import LoginForm from './LoginForm'

function makeJwt(payload) {
  const b64 = (obj) => btoa(JSON.stringify(obj)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`
}

describe('LoginForm', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('submits credentials, stores JWT and navigates to dashboard', async () => {
    const token = makeJwt({ email: 'admin@parivekshan.gov.in', role: 'admin', district: null })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ token, user: { email: 'admin@parivekshan.gov.in', role: 'admin' } }),
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <RoleProvider>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<LoginForm />} />
            <Route path="/dashboard" element={<div>Dashboard loaded</div>} />
          </Routes>
        </MemoryRouter>
      </RoleProvider>
    )

    await userEvent.type(screen.getByLabelText(/email/i), 'admin@parivekshan.gov.in')
    await userEvent.type(screen.getByLabelText(/password/i), 'secret-pass')
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }))

    await waitFor(() => expect(screen.getByText('Dashboard loaded')).toBeTruthy())
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/auth\/login$/)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      email: 'admin@parivekshan.gov.in',
      password: 'secret-pass',
    })
    expect(localStorage.getItem('parivekshan.token')).toBe(token)
  })

  it('shows an error on invalid credentials', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Invalid credentials' }),
    }))

    render(
      <RoleProvider>
        <MemoryRouter><LoginForm /></MemoryRouter>
      </RoleProvider>
    )

    await userEvent.type(screen.getByLabelText(/email/i), 'admin@parivekshan.gov.in')
    await userEvent.type(screen.getByLabelText(/password/i), 'wrong')
    await userEvent.click(screen.getByRole('button', { name: /sign in/i }))

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Invalid credentials'))
    expect(localStorage.getItem('parivekshan.token')).toBeNull()
  })
})
