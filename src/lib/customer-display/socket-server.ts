/**
 * Socket.io Server Singleton
 *
 * Provides a global Socket.io server instance for customer display synchronization.
 * Uses singleton pattern to ensure only one server instance exists across API routes.
 */

import { Server as SocketIOServer } from 'socket.io'
import { Server as HTTPServer } from 'http'
import { prisma } from '@/lib/prisma'
import { currentOrganizationId, runForOrganization } from '@/lib/organization-context'
import { organizationMode, fallbackOrganization } from '@/lib/organizations'
import { organizationForConnection } from '@/lib/request-organization'

/**
 * MBM-384 phase 6: rooms belong to an organization. Each connection takes its
 * organization when it connects (session cookie, else device key, else the
 * only organization); every room it joins and every message sent from a
 * request is prefixed "org:<id>:", so chat, notifications and customer
 * displays never mix organizations. With no organizations, room names are
 * unchanged.
 */
export function roomFor(organizationId: string | null, room: string): string {
  if (organizationMode() === 'legacy') return room
  return `org:${organizationId ?? 'none'}:${room}`
}
/** The room, for the organization of the current request / job */
const here = (room: string) => roomFor(currentOrganizationId() ?? fallbackOrganization()?.id ?? null, room)
/** Run socket work (database lookups) inside the connection's organization */
const within = <T>(organizationId: string | null, fn: () => T): T => (organizationId ? runForOrganization(organizationId, fn) : fn())

// Use global to share the instance across Next.js webpack bundles and the custom server ts-node process
const g = global as typeof globalThis & { __socketio?: SocketIOServer }

function getIo(): SocketIOServer | null { return g.__socketio ?? null }
function setIo(server: SocketIOServer): void { g.__socketio = server }

interface RoomJoinData {
  room: string
}

interface CartUpdateData {
  room: string
  message: any
}

/**
 * Initialize Socket.io server (call once)
 */
export function initSocketServer(httpServer: HTTPServer): SocketIOServer {
  if (getIo()) {
    console.log('Socket.io server already initialized')
    return getIo()!
  }

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: '*', // Configure based on environment
      methods: ['GET', 'POST']
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 60000,
    pingInterval: 25000
  })

  setIo(io)

  // MBM-384: the connection's organization, once, when it connects
  io.use((socket, next) => {
    organizationForConnection(socket.request)
      .then(id => { socket.data.organizationId = id; next() })
      .catch(() => { socket.data.organizationId = null; next() })
  })

  // Connection handler
  io.on('connection', (socket) => {
    const clientId = socket.id
    const orgId: string | null = socket.data.organizationId ?? null
    const R = (room: string) => roomFor(orgId, room)
    console.log(`[Socket.io] Client connected: ${clientId}`)

    // Join room event
    socket.on('join-room', (data: RoomJoinData) => {
      try {
        const { room } = data
        socket.join(R(room))
        console.log(`[Socket.io] Client ${clientId} joined room: ${room}`)

        // Confirm room join
        socket.emit('room-joined', { room })
      } catch (error) {
        console.error('[Socket.io] Error joining room:', error)
        socket.emit('error', { message: 'Failed to join room' })
      }
    })

    // Cart update event
    socket.on('cart-update', (data: CartUpdateData) => {
      try {
        const { room, message } = data

        // Broadcast to all clients in the room except sender
        socket.to(R(room)).emit('cart-update', message)

        console.log(`[Socket.io] Cart update broadcast to room: ${room}`)
      } catch (error) {
        console.error('[Socket.io] Error broadcasting cart update:', error)
        socket.emit('error', { message: 'Failed to broadcast cart update' })
      }
    })

    // Join global chat room
    socket.on('join-chat-room', () => {
      socket.join(R('chat:general'))
      console.log(`[Socket.io] Client ${clientId} joined chat:general`)
    })

    // MBM-351: one room per signed-in session, so a manager can sign out one
    // workstation's session (session:force-logout) without touching the others
    socket.on('join-session-room', (data: { sessionId: string }) => {
      if (typeof data?.sessionId === 'string' && data.sessionId.length < 200) {
        socket.join(R(`session:${data.sessionId}`))
      }
    })

    // Join personal notification room — client sends their userId
    socket.on('join-notification-room', (data: { userId: string }) => {
      try {
        const room = `user:${data.userId}`
        socket.join(R(room))
        ;(socket as any).__userId = data.userId
        // Broadcast presence change to chat room
        io.to(R('chat:general')).emit('user:online', { userId: data.userId })
        console.log(`[Socket.io] Client ${clientId} joined notification room: ${room}`)
        socket.emit('notification-room-joined', { room })
      } catch (error) {
        console.error('[Socket.io] Error joining notification room:', error)
      }
    })

    // Chat typing indicators — ephemeral, not persisted. General broadcasts
    // to the shared room; for a DM/group the audience is looked up from the
    // database (current ChatParticipants rows), not trusted from the client
    // — so a user can never receive a typing indicator for a conversation
    // they aren't actually in, even if a client sent a wrong/stale room id.
    socket.on('chat:typing', (data: { roomId: string | null; userId: string; userName: string }) => {
      if (!data.roomId) {
        socket.to(R('chat:general')).emit('chat:typing', data)
        return
      }
      within(orgId, () => prisma.chatParticipants.findMany({ where: { roomId: data.roomId! }, select: { userId: true } }))
        .then(rows => {
          for (const row of rows) {
            if (row.userId && row.userId !== data.userId) io.to(R(`user:${row.userId}`)).emit('chat:typing', data)
          }
        })
        .catch(err => console.error('[Socket.io] chat:typing lookup error:', err))
    })
    socket.on('chat:stop-typing', (data: { roomId: string | null; userId: string }) => {
      if (!data.roomId) {
        socket.to(R('chat:general')).emit('chat:stop-typing', data)
        return
      }
      within(orgId, () => prisma.chatParticipants.findMany({ where: { roomId: data.roomId! }, select: { userId: true } }))
        .then(rows => {
          for (const row of rows) {
            if (row.userId && row.userId !== data.userId) io.to(R(`user:${row.userId}`)).emit('chat:stop-typing', data)
          }
        })
        .catch(err => console.error('[Socket.io] chat:stop-typing lookup error:', err))
    })

    // Return list of currently online user IDs by inspecting live room membership
    socket.on('chat:get-online-users', () => {
      const rooms = io.sockets.adapter.rooms
      const onlineIds: string[] = []
      const prefix = R('user:') // this organization's users only
      rooms.forEach((_sockets, roomName) => {
        if (roomName.startsWith(prefix)) {
          onlineIds.push(roomName.slice(prefix.length))
        }
      })
      socket.emit('chat:online-users', { onlineIds })
    })

    // Ping/pong for keepalive
    socket.on('ping', () => {
      socket.emit('pong')
    })

    // Disconnection
    socket.on('disconnect', (reason) => {
      console.log(`[Socket.io] Client disconnected: ${clientId}, reason: ${reason}`)
      const userId = (socket as any).__userId as string | undefined
      if (userId) {
        // Only broadcast offline if no other socket is still in the room
        const room = R(`user:${userId}`)
        const roomSockets = io.sockets.adapter.rooms.get(room)
        if (!roomSockets || roomSockets.size === 0) {
          io.to(R('chat:general')).emit('user:offline', { userId })
        }
      }
    })

    // Error handling
    socket.on('error', (error) => {
      console.error(`[Socket.io] Socket error for client ${clientId}:`, error)
    })
  })

  // Server-level error handling
  io.engine.on('connection_error', (err) => {
    console.error('[Socket.io] Connection error:', err)
  })

  console.log('[Socket.io] Server initialized successfully')
  return io
}

/**
 * Get existing Socket.io server instance
 */
export function getSocketServer(): SocketIOServer | null {
  return getIo()
}

/**
 * Check if Socket.io server is initialized
 */
export function isSocketServerInitialized(): boolean {
  return getIo() !== null
}

/**
 * Manually set the Socket.io server instance (for custom server setups)
 */
export function setSocketServer(server: SocketIOServer): void {
  setIo(server)
}

/**
 * Emit a notification event to all sockets in a user's personal room.
 * Room name convention: "user:{userId}"
 * No-op if the socket server is not initialized (server still saves to DB).
 */
export function emitToUser(userId: string, eventName: string, payload: unknown): void {
  const io = getIo()
  if (!io) return
  io.to(here(`user:${userId}`)).emit(eventName, payload)
}

/**
 * Emit an event to all sockets in a named room (e.g. "chat:general").
 */
export function emitToRoom(room: string, eventName: string, payload: unknown): void {
  const io = getIo()
  if (!io) return
  io.to(here(room)).emit(eventName, payload)
}

/**
 * Emit an event to a specific set of users via their personal rooms.
 * Useful for targeted/private chat messages.
 */
export function emitToUsers(userIds: string[], eventName: string, payload: unknown): void {
  const io = getIo()
  if (!io) return
  for (const userId of userIds) {
    io.to(here(`user:${userId}`)).emit(eventName, payload)
  }
}
