import { NextRequest, NextResponse } from 'next/server'
// @ts-expect-error bwip-js's types don't resolve with this tsconfig (same as src/lib/barcode-image-generator.ts); it works at runtime
import bwipjs from 'bwip-js'
import { prisma } from '@/lib/prisma'
import { getHomeAccess } from '@/lib/home-stock/shared'

// MBM-408 GET /api/home-stock/places/[id]/qr?origin=https://host:port
// A QR code (PNG) that opens this place's "What's in here" page. The origin
// comes from the browser (the address the household actually uses); only the
// place's own page path is ever encoded.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const place = await prisma.businessLocations.findUnique({ where: { id }, select: { businessId: true } })
    if (!place) return NextResponse.json({ error: 'Place not found' }, { status: 404 })
    const a = await getHomeAccess(place.businessId)
    if (a instanceof NextResponse) return a
    let origin = new URL(request.url).origin
    const given = new URL(request.url).searchParams.get('origin')
    if (given) {
      try {
        const u = new URL(given)
        if (u.protocol === 'http:' || u.protocol === 'https:') origin = u.origin
      } catch { /* keep the request's own origin */ }
    }
    const png = await bwipjs.toBuffer({ bcid: 'qrcode', text: `${origin}/home/places/${id}`, scale: 4, eclevel: 'M' } as any)
    return new NextResponse(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600' } })
  } catch (error) {
    console.error('[home-stock] place QR failed:', error)
    return NextResponse.json({ error: 'Failed to make the QR code' }, { status: 500 })
  }
}
