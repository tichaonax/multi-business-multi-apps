import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getReleaseInfo } from '@/lib/release-info'
import { currentOrganizationId, runForOrganization } from '@/lib/organization-context'
import { organizationMode, listOrganizations } from '@/lib/organizations'

// Track server start time
const SERVER_START_TIME = Date.now()

/**
 * Format uptime milliseconds to human-readable string
 */
function formatUptime(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours % 24 > 0) parts.push(`${hours % 24}h`)
  if (minutes % 60 > 0) parts.push(`${minutes % 60}m`)

  return parts.length > 0 ? parts.join(' ') : '0m'
}

export async function GET() {
  try {
    const check = async () => {
      // Test database connection
      await prisma.$executeRaw`SELECT 1 as test`
      // Get user count as an additional test
      return prisma.users.count()
    }
    // MBM-384: with several organizations an anonymous check (install-release.ps1)
    // has none, so it checks the default organization's database
    const fallback = !currentOrganizationId() && organizationMode() === 'multi'
      ? listOrganizations().find(o => o.isDefault && o.isActive) : null
    const userCount = fallback ? await runForOrganization(fallback.id, check) : await check()

    // Calculate uptime
    const uptimeMs = Date.now() - SERVER_START_TIME
    const startTime = new Date(SERVER_START_TIME).toISOString()

    const response = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: {
        milliseconds: uptimeMs,
        formatted: formatUptime(uptimeMs)
      },
      startTime,
      database: 'connected',
      userCount,
      environment: process.env.NODE_ENV,
      // MBM-341: the release this server is running (install-release.ps1 checks it)
      release: getReleaseInfo(),
    }

    return new Response(JSON.stringify(response), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'X-Health-Check': 'true',
      }
    })
  } catch (error) {
    console.error('Health check failed:', error)

    const errorResponse = {
      status: 'unhealthy',
      timestamp: new Date().toISOString(),
      database: 'disconnected',
      error: error instanceof Error ? error.message : 'Unknown error',
      environment: process.env.NODE_ENV
    }

    return new Response(JSON.stringify(errorResponse), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'X-Health-Check': 'true',
      }
    })
  }
}
