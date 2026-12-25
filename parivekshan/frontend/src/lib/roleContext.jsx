import React, { createContext, useContext, useState, useEffect } from 'react'
import { getToken, setToken, decodeToken, login as apiLogin } from './api'

const RoleContext = createContext(null)

function sessionFromToken(token) {
  const payload = decodeToken(token)
  if (!payload || !payload.email || !payload.role) return null
  return { email: payload.email, role: payload.role, district: payload.district || null, token }
}

export function RoleProvider({ children }) {
  const [session, setSession] = useState(() => sessionFromToken(getToken()))

  useEffect(() => {
    const onExpired = () => setSession(null)
    window.addEventListener('parivekshan:auth-expired', onExpired)
    return () => window.removeEventListener('parivekshan:auth-expired', onExpired)
  }, [])

  const login = async (email, password) => {
    const data = await apiLogin(email, password)
    const next = sessionFromToken(data.token)
    setSession(next)
    return next
  }

  const clearRole = () => {
    setToken(null)
    setSession(null)
  }

  return (
    <RoleContext.Provider value={{ email: session?.email ?? '', role: session?.role ?? null, district: session?.district ?? null, token: session?.token ?? null, login, clearRole }}>
      {children}
    </RoleContext.Provider>
  )
}

export function useRole() {
  return useContext(RoleContext)
}
