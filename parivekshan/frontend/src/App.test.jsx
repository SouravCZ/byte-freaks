import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { RoleProvider } from './lib/roleContext'
import { Protected } from './App'

describe('Protected route', () => {
  beforeEach(() => localStorage.clear())

  it('redirects to /login when no JWT token is present', () => {
    render(
      <RoleProvider>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Routes>
            <Route path="/dashboard" element={<Protected><div>Secret dashboard</div></Protected>} />
            <Route path="/login" element={<div>Sign in page</div>} />
          </Routes>
        </MemoryRouter>
      </RoleProvider>
    )
    expect(screen.getByText('Sign in page')).toBeTruthy()
    expect(screen.queryByText('Secret dashboard')).toBeNull()
  })

  it('renders children when a decodable JWT token is present', () => {
    const payload = btoa(JSON.stringify({ email: 'admin@parivekshan.gov.in', role: 'admin' }))
      .replace(/=+$/, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
    localStorage.setItem('parivekshan.token', `hdr.${payload}.sig`)

    render(
      <RoleProvider>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Routes>
            <Route path="/dashboard" element={<Protected><div>Secret dashboard</div></Protected>} />
            <Route path="/login" element={<div>Sign in page</div>} />
          </Routes>
        </MemoryRouter>
      </RoleProvider>
    )
    expect(screen.getByText('Secret dashboard')).toBeTruthy()
  })
})
