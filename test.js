import test from 'node:test'
import assert from 'node:assert'
import { once } from 'node:events'
import WebSocket from 'ws'
import { start } from './server.js'
import { TEXTS } from './public/texts.js'

const server = start(':memory:', 0)
await once(server, 'listening')
const address = `127.0.0.1:${server.address().port}`
const open = []
test.after(() => {
  for (const socket of open) socket.terminate()
  server.close()
})

// a person with cookie, requests and socket
async function person(username) {
  let cookie = ''
  const call = async (method, path, body) => {
    const response = await fetch(`http://${address}/api/${path}`, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    const text = await response.text()
    return { status: response.status, data: text && JSON.parse(text) }
  }
  const { data } = await call('POST', 'register', { username, password: 'password1' })
  return { id: data.id, call, connect: () => connect(cookie) }
}

async function connect(cookie, origin = `http://${address}`) {
  const socket = new WebSocket(`ws://${address}/socket`, { headers: { cookie, origin } })
  open.push(socket)
  const received = []
  socket.on('message', data => received.push(JSON.parse(data)))
  await once(socket, 'open')
  return {
    socket, received,
    send: event => socket.send(typeof event === 'string' ? event : JSON.stringify(event)),
    // waits for an event of this type and removes it from the list
    async next(type) {
      for (let i = 0; i < 200; i++) {
        const index = received.findIndex(event => event.type === type)
        if (index >= 0) return received.splice(index, 1)[0]
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error(`${type} did not arrive`)
    }
  }
}

const talk = async (from, ...usernames) => (await from.call('POST', 'conversations', { usernames })).data.id

test('messages arrive in real time and show when they were read', async () => {
  const [ana, bia] = [await person('ana'), await person('bia')]
  const id = await talk(ana, 'BIA')
  const [a, b] = [await ana.connect(), await bia.connect()]
  assert.deepStrictEqual(await a.next('online'), { type: 'online', user: bia.id, online: true })

  a.send({ type: 'send', conversation: id, text: ' hi ' })
  const { message } = await b.next('message')
  assert.strictEqual(message.text, 'hi')
  assert.ok(Math.abs(Date.now() - message.sent) < 5000)
  assert.strictEqual((await bia.call('GET', 'conversations')).data[0].unread, 1)

  b.send({ type: 'read', conversation: id })
  assert.deepStrictEqual(await a.next('read'), { type: 'read', conversation: id, user: bia.id, last: message.id })
  assert.strictEqual((await bia.call('GET', 'conversations')).data[0].unread, 0)

  b.socket.close()
  assert.strictEqual((await a.next('online')).online, false)
})

test('two people have one conversation, groups are new', async () => {
  const caio = await person('caio')
  await person('duda')
  await person('edu')
  assert.strictEqual(await talk(caio, 'duda'), await talk(caio, 'duda'))
  assert.notStrictEqual(await talk(caio, 'duda', 'edu'), await talk(caio, 'duda', 'edu'))
  assert.strictEqual((await caio.call('POST', 'conversations', { usernames: ['nobody'] })).data.error, 'user')
  assert.strictEqual((await caio.call('POST', 'conversations', { usernames: ['caio'] })).data.error, 'people')
})

test('loads old messages in parts', async () => {
  const fabio = await person('fabio')
  await person('gabi')
  const id = await talk(fabio, 'gabi')
  for (let part = 0; part < 2; part++) {
    const socket = await fabio.connect() // a new socket, because each one has a limit of messages
    for (let i = 0; i < 30; i++) socket.send({ type: 'send', conversation: id, text: String(part * 30 + i) })
    for (let i = 0; i < 30; i++) await socket.next('message')
  }
  const last = (await fabio.call('GET', `conversations/${id}/messages`)).data
  assert.deepStrictEqual([last.messages.length, last.more, last.messages.at(-1).text], [50, true, '59'])
  const first = (await fabio.call('GET', `conversations/${id}/messages?before=${last.messages[0].id}`)).data
  assert.deepStrictEqual([first.messages.length, first.more, first.messages[0].text], [10, false, '0'])
})

test('nobody can read or write in a conversation of other people', async () => {
  const [hugo, spy] = [await person('hugo'), await person('spy')]
  await person('iara')
  const id = await talk(hugo, 'iara')
  const [h, s] = [await hugo.connect(), await spy.connect()]
  assert.strictEqual((await spy.call('GET', `conversations/${id}/messages`)).status, 404)
  assert.deepStrictEqual((await spy.call('GET', 'conversations')).data, [])
  for (const type of ['send', 'read']) {
    s.send({ type, conversation: id, text: 'x' })
    assert.strictEqual((await s.next('error')).error, 'missing')
  }
  h.send({ type: 'send', conversation: id, text: 'secret' })
  await h.next('message')
  assert.deepStrictEqual(s.received, [])
})

test('the socket needs a session and the same site', async () => {
  await assert.rejects(connect(''), /401/)
  const joao = await person('joao')
  const socket = await joao.connect()
  const { headers } = await fetch(`http://${address}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"joao","password":"password1"}' })
  await assert.rejects(connect(headers.get('set-cookie').split(';')[0], 'http://other.com'), /401/)

  const closed = once(socket.socket, 'close')
  await joao.call('POST', 'logout')
  await closed
  assert.strictEqual((await joao.call('GET', 'conversations')).status, 401)
})

test('refuses invalid messages and too many of them', async () => {
  const leo = await person('leo')
  await person('mia')
  const id = await talk(leo, 'mia')
  const socket = await leo.connect()
  for (const text of ['', '  ', 'x'.repeat(2001), 5, undefined]) {
    socket.send({ type: 'send', conversation: id, text })
    assert.strictEqual((await socket.next('error')).error, 'message')
  }
  for (const event of ['{ broken', 'null', '{"type":"constructor"}']) {
    socket.send(event)
    assert.strictEqual((await socket.next('error')).error, 'request')
  }
  for (let i = 0; i < 40; i++) socket.send({ type: 'read', conversation: id })
  assert.strictEqual((await socket.next('error')).error, 'slow')
})

test('changes the profile', async () => {
  const [nina, otto] = [await person('nina'), await person('otto')]
  await talk(nina, 'otto')
  const socket = await otto.connect()
  assert.strictEqual((await nina.call('PUT', 'me', { name: ' Nina S. ', bio: 'hello' })).status, 204)
  await socket.next('conversations')
  const member = (await otto.call('GET', 'conversations')).data[0].members.find(item => item.id === nina.id)
  assert.deepStrictEqual([member.name, member.bio, member.password], ['Nina S.', 'hello', undefined])
  assert.strictEqual((await nina.call('PUT', 'me', { name: 'x'.repeat(41), bio: '' })).data.error, 'name')
})

test('has the same texts in both languages', () => {
  assert.deepStrictEqual(Object.keys(TEXTS.en), Object.keys(TEXTS.pt))
  assert.deepStrictEqual(Object.keys(TEXTS.en.errors), Object.keys(TEXTS.pt.errors))
})
