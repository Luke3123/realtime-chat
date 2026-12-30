import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const DAY = 24 * 60 * 60 * 1000
const slowHash = promisify(scrypt)
const quickHash = text => createHash('sha256').update(text).digest('hex')

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + (await slowHash(password, salt, 32)).toString('hex')
}

async function samePassword(password, saved) {
  const hashed = await hashPassword(password, saved.split(':')[0])
  return timingSafeEqual(Buffer.from(hashed), Buffer.from(saved))
}

// the database keeps only the hash of the token, so nobody can log in with a copy of it
export function sessionOf(request) {
  const token = /(?:^|; )session=([\w-]+)/.exec(request.headers.cookie ?? '')?.[1]
  return token && quickHash(token)
}

export function userOf(db, request) {
  return db.prepare(`SELECT users.id, username, name, bio FROM sessions JOIN users ON users.id = sessions.user_id
                     WHERE sessions.token = ? AND sessions.expires > ?`).get(sessionOf(request) ?? '', Date.now())
}

export function addAuth(app, db, onLogout) {
  const failures = new Map() // username -> { count, until }

  function startSession(response, id) {
    const token = randomBytes(32).toString('base64url')
    db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now())
    db.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)').run(quickHash(token), id, Date.now() + 30 * DAY)
    response.cookie('session', token, {
      httpOnly: true, sameSite: 'strict', maxAge: 30 * DAY, secure: process.env.NODE_ENV === 'production'
    })
  }

  app.post('/api/register', async (request, response) => {
    const { username, password } = request.body ?? {}
    if (typeof username !== 'string' || !/^[a-z0-9_]{3,20}$/i.test(username)) return response.status(400).json({ error: 'username' })
    if (typeof password !== 'string' || password.length < 8 || password.length > 100) return response.status(400).json({ error: 'password' })
    const saved = await hashPassword(password)
    const { changes, lastInsertRowid } = db.prepare('INSERT OR IGNORE INTO users (username, password) VALUES (?, ?)').run(username, saved)
    if (!changes) return response.status(409).json({ error: 'taken' })
    startSession(response, lastInsertRowid)
    response.status(201).json({ id: lastInsertRowid, username })
  })

  app.post('/api/login', async (request, response) => {
    const username = String(request.body?.username ?? '').toLowerCase().slice(0, 20)
    const password = String(request.body?.password ?? '').slice(0, 100)
    const failed = failures.get(username)
    if (failed?.count >= 10 && failed.until > Date.now()) return response.status(429).json({ error: 'wait' })

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username)
    // also hashes when the user does not exist, so the time of the answer does not tell it
    const correct = user ? await samePassword(password, user.password) : (await hashPassword(password), false)
    if (!correct) {
      const count = failed?.until > Date.now() ? failed.count + 1 : 1
      failures.set(username, { count, until: Date.now() + 10 * 60 * 1000 })
      return response.status(401).json({ error: 'login' })
    }
    failures.delete(username)
    startSession(response, user.id)
    response.json({ id: user.id, username: user.username })
  })

  app.post('/api/logout', (request, response) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(sessionOf(request) ?? '')
    onLogout(sessionOf(request))
    response.clearCookie('session').status(204).end()
  })

  // everything declared after this needs a login
  app.use('/api', (request, response, next) => {
    request.user = userOf(db, request)
    if (!request.user) return response.status(401).json({ error: 'session' })
    next()
  })

  app.get('/api/me', (request, response) => response.json(request.user))
}
