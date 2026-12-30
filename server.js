import express from 'express'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { addAuth, sessionOf, userOf } from './auth.js'
import { openDatabase } from './database.js'

const PAGE = 50 // messages loaded each time

export function start(file, port) {
  const db = openDatabase(file)
  const sockets = new Map() // user id -> open sockets, one for each tab

  const app = express()
  app.disable('x-powered-by')
  app.use((request, response, next) => {
    response.set({ 'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' })
    next()
  })
  app.use(express.static(fileURLToPath(new URL('public', import.meta.url))))
  app.use(express.json({ limit: '10kb' }))
  addAuth(app, db, session => {
    for (const socket of server.clients) if (socket.session === session) socket.close()
  })

  // database

  const isMember = (conversation, user) =>
    db.prepare('SELECT 1 FROM members WHERE conversation_id = ? AND user_id = ?').get(Number(conversation) || 0, user) !== undefined

  const memberIds = conversation =>
    db.prepare('SELECT user_id FROM members WHERE conversation_id = ?').all(conversation).map(row => row.user_id)

  function conversationsOf(user) {
    const rows = db.prepare(`
      SELECT conversation_id AS id, (SELECT COUNT(*) FROM messages
        WHERE messages.conversation_id = members.conversation_id AND messages.id > last_read AND messages.user_id <> ?) AS unread
      FROM members WHERE user_id = ?`).all(user, user)
    return rows.map(row => ({
      ...row,
      members: db.prepare(`SELECT id, username, name, bio, last_read FROM members JOIN users ON users.id = user_id
                           WHERE conversation_id = ?`).all(row.id).map(member => ({ ...member, online: sockets.has(member.id) })),
      last: db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1').get(row.id) ?? null
    }))
  }

  // routes

  app.put('/api/me', (request, response) => {
    const { name, bio } = request.body ?? {}
    if (typeof name !== 'string' || name.trim().length > 40) return response.status(400).json({ error: 'name' })
    if (typeof bio !== 'string' || bio.trim().length > 200) return response.status(400).json({ error: 'bio' })
    db.prepare('UPDATE users SET name = ?, bio = ? WHERE id = ?').run(name.trim(), bio.trim(), request.user.id)
    send([request.user.id, ...contactsOf(request.user.id)], { type: 'conversations' })
    response.status(204).end()
  })

  app.get('/api/conversations', (request, response) => response.json(conversationsOf(request.user.id)))

  app.post('/api/conversations', (request, response) => {
    const names = request.body?.usernames
    if (!Array.isArray(names) || names.length < 1 || names.length > 9) return response.status(400).json({ error: 'people' })
    const people = new Set([request.user.id])
    for (const name of names) {
      const found = db.prepare('SELECT id FROM users WHERE username = ?').get(String(name).trim())
      if (!found) return response.status(404).json({ error: 'user' })
      people.add(found.id)
    }
    if (people.size === 1) return response.status(400).json({ error: 'people' })

    const ids = [...people]
    // two people always have the same conversation, groups are always new
    const existing = ids.length === 2 && db.prepare(`SELECT conversation_id AS id FROM members GROUP BY conversation_id
                                                     HAVING COUNT(*) = 2 AND SUM(user_id IN (?, ?)) = 2`).get(...ids)
    if (existing) return response.json({ id: existing.id })
    const id = db.prepare('INSERT INTO conversations DEFAULT VALUES').run().lastInsertRowid
    for (const person of ids) db.prepare('INSERT INTO members (conversation_id, user_id) VALUES (?, ?)').run(id, person)
    send(ids, { type: 'conversations' })
    response.status(201).json({ id })
  })

  app.get('/api/conversations/:id/messages', (request, response) => {
    if (!isMember(request.params.id, request.user.id)) return response.status(404).json({ error: 'missing' })
    const before = Number(request.query.before) || Number.MAX_SAFE_INTEGER
    const messages = db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?')
      .all(request.params.id, before, PAGE + 1)
    response.json({ more: messages.length > PAGE, messages: messages.slice(0, PAGE).reverse() })
  })

  app.use('/api', (request, response) => response.status(404).json({ error: 'missing' }))
  app.use((error, request, response, next) => {
    if (error.status >= 400 && error.status < 500) return response.status(error.status).json({ error: 'request' })
    console.error(error)
    response.status(500).json({ error: 'server' })
  })

  // real time

  function send(users, event) {
    for (const user of users) for (const socket of sockets.get(user) ?? []) socket.send(JSON.stringify(event))
  }

  const contactsOf = user => db.prepare(`SELECT DISTINCT other.user_id FROM members JOIN members AS other USING (conversation_id)
    WHERE members.user_id = ? AND other.user_id <> ?`).all(user, user).map(row => row.user_id)

  const actions = {
    send(user, { conversation, text }) {
      if (typeof text !== 'string' || !text.trim() || text.length > 2000) return 'message'
      const message = db.prepare('INSERT INTO messages (conversation_id, user_id, text, sent) VALUES (?, ?, ?, ?) RETURNING *')
        .get(conversation, user, text.trim(), Date.now())
      send(memberIds(conversation), { type: 'message', message })
    },
    read(user, { conversation }) {
      const last = db.prepare('SELECT MAX(id) AS id FROM messages WHERE conversation_id = ?').get(conversation).id ?? 0
      const { changes } = db.prepare('UPDATE members SET last_read = ? WHERE conversation_id = ? AND user_id = ? AND last_read < ?')
        .run(last, conversation, user, last)
      if (changes) send(memberIds(conversation), { type: 'read', conversation, user, last })
    }
  }

  const server = app.listen(port, '127.0.0.1')
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: 10_000 })
  server.clients = socketServer.clients

  server.on('upgrade', (request, connection, head) => {
    const user = userOf(db, request)
    // other sites must not be able to open a socket with the cookie of the user
    const sameSite = request.headers.origin?.replace(/^https?:\/\//, '') === request.headers.host
    if (!user || !sameSite || request.url !== '/socket') return connection.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    socketServer.handleUpgrade(request, connection, head, socket => connect(socket, request, user.id))
  })

  function connect(socket, request, user) {
    socket.session = sessionOf(request)
    socket.alive = true
    if (!sockets.has(user)) sockets.set(user, new Set())
    sockets.get(user).add(socket)
    if (sockets.get(user).size === 1) send(contactsOf(user), { type: 'online', user, online: true })

    let recent = []
    socket.on('pong', () => { socket.alive = true })
    socket.on('error', () => {})
    socket.on('message', data => {
      if (!userOf(db, request)) return socket.close() // the session ended
      const fail = error => socket.send(JSON.stringify({ type: 'error', error }))
      recent = recent.filter(time => time > Date.now() - 10_000)
      if (recent.push(Date.now()) > 40) return fail('slow')
      let event
      try {
        event = JSON.parse(data)
      } catch {
        return fail('request')
      }
      if (!Object.hasOwn(actions, event?.type)) return fail('request')
      if (!isMember(event.conversation, user)) return fail('missing')
      const error = actions[event.type](user, event)
      if (error) fail(error)
    })
    socket.on('close', () => {
      sockets.get(user).delete(socket)
      if (sockets.get(user).size > 0) return
      sockets.delete(user)
      if (db.isOpen) send(contactsOf(user), { type: 'online', user, online: false })
    })
  }

  // finds connections that were lost without closing
  const heartbeat = setInterval(() => {
    for (const socket of socketServer.clients) {
      if (!socket.alive) socket.terminate()
      socket.alive = false
      socket.ping()
    }
  }, 30_000)

  server.on('close', () => {
    clearInterval(heartbeat)
    db.close()
  })
  return server
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = process.env.PORT ?? 3001
  start('chat.db', port).on('listening', () => console.log(`http://localhost:${port}`))
}
