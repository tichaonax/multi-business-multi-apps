import { NextAuthOptions } from 'next-auth'
import { PrismaAdapter } from '@auth/prisma-adapter'
import CredentialsProvider from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { prisma } from './prisma'
import { SessionUser } from './permission-utils'
import { registerSession, isSessionAllowed, markSignedOut } from './user-sessions'
import { organizationMode, fallbackOrganization, findOrganization } from './organizations'
import { currentOrganizationId, enterOrganizationForSignIn } from './organization-context'
import { findSignInOrganization } from './user-directory'
import { systemDb } from './system-db'

/**
 * MBM-384: an overall system administrator (system database), if this email is
 * one. A missing system database (before the rollout) means "no".
 */
async function systemAdministratorSignIn(identifier: string, password: string) {
  let admin
  try {
    admin = await systemDb().systemAdmins.findUnique({ where: { email: identifier.trim().toLowerCase() } })
  } catch {
    return undefined
  }
  if (!admin) return undefined
  if (!admin.isActive || !(await bcrypt.compare(password, admin.passwordHash))) return null
  await systemDb().systemAdmins.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } })
  return { id: admin.id, email: admin.email, name: admin.name, role: 'SYSTEM_ADMINISTRATOR', kind: 'SYSTEM_ADMIN', organizationId: null }
}

console.log('🔐 Auth configuration loading at:', new Date().toISOString())
console.log('🔑 NEXTAUTH_SECRET configured:', !!process.env.NEXTAUTH_SECRET)

// Allow HTTP cookies when NEXTAUTH_URL explicitly uses http:// (e.g., LAN access)
const useSecureCookies = process.env.NODE_ENV === 'production' && !process.env.NEXTAUTH_URL?.startsWith('http://')

export const authOptions: NextAuthOptions = {
  adapter: PrismaAdapter(prisma) as NextAuthOptions['adapter'],
  session: {
    strategy: 'jwt',
    maxAge: 8 * 60 * 60, // 8 hours — one workday; prevents stale sessions persisting
  },
  cookies: {
    sessionToken: {
      name: `multi-business.session-token`,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: useSecureCookies,
      },
    },
    csrfToken: {
      name: `multi-business.csrf-token`,
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: useSecureCookies,
      },
    },
    callbackUrl: {
      name: `multi-business.callback-url`,
      options: {
        sameSite: 'lax',
        path: '/',
        secure: useSecureCookies,
      },
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
  // Removed trustHost as it's not available in NextAuth v4
  // Instead, we'll handle URL validation in callbacks
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        identifier: { label: 'Email or Username', type: 'text' },
        password: { label: 'Password', type: 'password' }
      },
    async authorize(credentials, req) {
        // --- Card scan path: employee scans their ID card on the login screen ---
        const c = credentials as Record<string, string> | undefined
        const multiOrg = organizationMode() !== 'legacy'
        if (c?.type === 'card' && c?.employeeNumber) {
          // MBM-384: a card says nothing about the organization; the till's
          // (device key, phase 6) or, with one organization, that one
          if (multiOrg) {
            const orgId = currentOrganizationId() ?? fallbackOrganization()?.id
            if (!orgId) {
              console.log('❌ Card scan: this device is not enrolled in an organization')
              return null
            }
            enterOrganizationForSignIn(orgId)
          }
          const emp = await prisma.employees.findFirst({
            where: { employeeNumber: c.employeeNumber, isActive: true },
            select: {
              users: { select: { id: true, email: true, name: true, role: true, isActive: true, isSuspended: true } },
            },
          })
          if (!emp?.users || !emp.users.isActive) {
            console.log('❌ Card scan: no active user account for employee:', c.employeeNumber)
            return null
          }
          // MBM-351: a suspended user can't sign in until a manager lifts it
          if (emp.users.isSuspended) throw new Error('ACCOUNT_SUSPENDED')
          console.log('✅ Card scan login for:', emp.users.email)
          return { id: emp.users.id, email: emp.users.email, name: emp.users.name, role: emp.users.role, organizationId: multiOrg ? currentOrganizationId() : null } as any
        }

        // --- Normal email / password path ---
        console.log('🔐 Authorization attempt for:', credentials?.identifier)

        if (!credentials?.identifier || !credentials?.password) {
          console.log('❌ Missing credentials')
          return null
        }

        // MBM-384: the overall system administrator signs in here too (→ /system)
        const admin = await systemAdministratorSignIn(credentials.identifier, credentials.password)
        if (admin !== undefined) {
          console.log(admin ? '✅ System administrator signed in' : '❌ System administrator sign-in refused')
          return admin as any
        }

        // MBM-384: the email / username tells which organization's database to check
        let organizationId: string | null = null
        if (multiOrg) {
          organizationId = await findSignInOrganization(credentials.identifier)
          if (!organizationId) {
            console.log('❌ No organization for:', credentials.identifier)
            return null
          }
          enterOrganizationForSignIn(organizationId)
        }

        console.log('🔍 Searching for user in database...')
        // Try to find user by email first, then by username
        let user = await prisma.users.findUnique({ where: { email: credentials.identifier } }) as any

        if (!user) {
          // If not found by email, try finding by username
          user = await prisma.users.findUnique({ where: { username: credentials.identifier } }) as any
        }

        if (!user) {
          console.log('❌ User not found:', credentials.identifier)
          return null
        }

        console.log('👤 User found:', { id: user.id, email: user.email, isActive: user.isActive })

        if (!user.isActive) {
          console.log('❌ User account is inactive')
          return null
        }

        console.log('🔒 Verifying password...')
        const isPasswordValid = await bcrypt.compare(
          credentials.password,
          user.passwordHash
        )

        if (!isPasswordValid) {
          console.log('❌ Invalid password')
          return null
        }

        // MBM-351: checked after the password, so it's only revealed to the account holder
        if (user.isSuspended) {
          console.log('❌ User account is suspended')
          throw new Error('ACCOUNT_SUSPENDED')
        }

        console.log('✅ Authentication successful for:', user.email)
        console.log('🎭 User system role:', user.role)

        // Return minimal data for JWT — business memberships are fetched
        // from DB on each request via getServerUser() to keep the cookie small.
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          organizationId,
          // MBM-387: a temporary password (set by an administrator) must be changed first
          mustChangePassword: !!(user as any).passwordResetRequired,
        } as any
      }
    })
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        const t: any = token
        t.role = (user as any).role
        t.name = (user as any).name || null
        // Only store role in JWT — permissions and businessMemberships are
        // fetched from DB per-request via getServerUser() to keep cookies small.
        t.sub = (user as any).id
        t.sessionId = `${t.sub}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
        t.loginTime = Date.now()
        // MBM-384: server.ts reads these from the cookie on every request
        t.organizationId = (user as any).organizationId ?? null
        t.kind = (user as any).kind === 'SYSTEM_ADMIN' ? 'SYSTEM_ADMIN' : 'USER'
        t.mustChangePassword = !!(user as any).mustChangePassword // MBM-387

        console.log('🔑 New session created:', t.sessionId, 'for user:', (user as any).email)
        // System administrators have no organization, so no Signed-in Users row
        if (t.kind === 'SYSTEM_ADMIN') return token
        // MBM-351: record the sign-in (workstation, time) for the Signed-in Users screen
        try { await registerSession(t.sessionId, t.sub) } catch (e) { console.error('[auth] could not record session:', e) }
      } else {
        // MBM-351: a manager may have signed this session out (or suspended the
        // user). Throwing makes NextAuth clear the cookie: signed out everywhere.
        const t: any = token
        if (t.kind === 'SYSTEM_ADMIN') return token
        if (!(await isSessionAllowed(t.sessionId, t.sub, t.loginTime))) {
          throw new Error('SESSION_ENDED')
        }
      }
      return token
    },
    async session({ session, token }) {
      if (token) {
        const s: any = session
        const t: any = token
        s.user = s.user || {}
        s.user.id = t.sub || s.user.id
        s.user.role = t.role
        s.user.name = t.name || s.user.name || null
        s.sessionId = t.sessionId
        s.loginTime = t.loginTime
        s.user.organizationId = t.organizationId ?? null
        s.user.kind = t.kind ?? 'USER'
        s.user.mustChangePassword = !!t.mustChangePassword // MBM-387
        // MBM-387: the header shows which organization this is (from the loaded list, no query)
        if (s.user.kind !== 'SYSTEM_ADMIN' && organizationMode() !== 'legacy') {
          const org = t.organizationId ? findOrganization(t.organizationId) : fallbackOrganization()
          s.user.organizationName = org?.name ?? null
        }
      }
      return session
    },
    async redirect({ url, baseUrl }) {
      // Allow redirects to the current host (supports both localhost and IP access)
      if (url.startsWith('/')) return `${baseUrl}${url}`
      // Allow redirects to the same origin
      if (new URL(url).origin === baseUrl) return url
      // For cross-origin redirects, allow them (needed for IP address access)
      return url
    },
  },
  events: {
    async signIn({ user, account, profile, isNewUser }) {
      console.log('✅ Sign-in event:', {
        userId: (user as any).id,
        email: (user as any).email,
        isNewUser,
        timestamp: new Date().toISOString()
      })
    },
    async signOut({ token, session }) {
      if ((token as any)?.kind !== 'SYSTEM_ADMIN') await markSignedOut((token as any)?.sessionId || (session as any)?.sessionId)
      console.log('🚪 Sign-out event:', {
        sessionId: (token as any)?.sessionId || (session as any)?.sessionId,
        userId: (token as any)?.sub || (session as any)?.users?.id,
        timestamp: new Date().toISOString()
      })
    },
  },
  pages: {
    signIn: '/auth/signin',
    signOut: '/auth/signin',
    error: '/auth/error', // Custom error page to avoid Next-Auth v4 Pages Router compatibility issues
  },
}