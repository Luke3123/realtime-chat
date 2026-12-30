import { TEXTS } from './texts.js'

const $ = selector => document.querySelector(selector)
let language = localStorage.language ?? (navigator.language.startsWith('pt') ? 'pt' : 'en')
let user = null
let socket = null
let conversations = []
let openId = null
let messages = []
let more = false

const t = key => TEXTS[language][key]
const errorText = error => TEXTS[language].errors[error.message] ?? error.message
const current = () => conversations.find(item => item.id === openId)
const nameOf = person => person.name || person.username
const others = conversation => conversation.members.filter(member => member.id !== user.id)

// el('button', { className: 'main', onclick }, 'text') creates an element; text is never read as HTML
function el(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties)
  element.append(...children)
  return element
}

async function api(method, path, body) {
  let response
  try {
    response = await fetch('/api/' + path, {
      method, body: body && JSON.stringify(body), headers: body && { 'Content-Type': 'application/json' }
    })
  } catch {
    throw new Error('connection')
  }
  if (response.status === 204) return null
  const data = await response.json()
  if (!response.ok) {
    if (data.error === 'session') leave()
    throw new Error(data.error)
  }
  return data
}

function showError(error) {
  $('#message').textContent = errorText(error)
  $('#message').hidden = false
  setTimeout(() => { $('#message').hidden = true }, 4000)
}

function openDialog(dialog) {
  return new Promise(resolve => {
    dialog.returnValue = ''
    dialog.onclose = () => resolve(dialog.returnValue === 'ok')
    dialog.showModal()
  })
}

// screen

function show() {
  document.documentElement.lang = language === 'pt' ? 'pt-BR' : 'en'
  for (const element of document.querySelectorAll('[data-text]')) element.textContent = t(element.dataset.text)
  for (const element of document.querySelectorAll('[data-hint]')) element.placeholder = element.ariaLabel = t(element.dataset.hint)
  for (const element of document.querySelectorAll('[data-label]')) element.ariaLabel = t(element.dataset.label)
  for (const element of document.querySelectorAll('.language')) element.textContent = t('language')
  $('#login').hidden = user !== null
  $('#chat').hidden = user === null
  if (!user) return
  $('#profile').textContent = nameOf(user)
  showConversations()
  showOpen()
}

function showConversations() {
  const sorted = conversations.toSorted((a, b) => (b.last?.id ?? Infinity) - (a.last?.id ?? Infinity) || b.id - a.id)
  $('#conversations').replaceChildren(...sorted.map(item => {
    const people = others(item)
    const element = el('button', { className: item.id === openId ? 'conversation open' : 'conversation', onclick: () => open(item.id) },
      el('strong', { className: people.some(person => person.online) ? 'online' : '' }, people.map(nameOf).join(', ')),
      el('small', {}, item.last?.text ?? t('noMessages')))
    if (item.unread) element.append(el('span', { className: 'unread' }, String(item.unread)))
    return element
  }))
  const unread = conversations.reduce((sum, item) => sum + item.unread, 0)
  document.title = unread ? `(${unread}) Chat` : 'Chat'
}

function showOpen() {
  const conversation = current()
  $('#chat').classList.toggle('talking', conversation !== undefined)
  $('#nothing').hidden = conversation !== undefined
  $('#open').hidden = conversation === undefined
  if (!conversation) return
  const people = others(conversation)
  $('#title').textContent = people.map(nameOf).join(', ')
  $('#about').textContent = people.length === 1
    ? [`@${people[0].username}`, t(people[0].online ? 'online' : 'offline'), people[0].bio].filter(Boolean).join(' · ')
    : people.map(person => `@${person.username} (${t(person.online ? 'online' : 'offline')})`).join(', ')
  $('#older').hidden = !more
  showMessages()
}

function showTime(time) {
  const date = new Date(time)
  const today = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(language === 'pt' ? 'pt-BR' : 'en-US', today ? { timeStyle: 'short' } : { dateStyle: 'short', timeStyle: 'short' })
}

function showMessages() {
  const conversation = current()
  const people = others(conversation)
  const readByAll = Math.min(...people.map(person => person.last_read))
  const box = $('#messages')
  const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80
  $('#list').replaceChildren(...messages.map(message => {
    const mine = message.user_id === user.id
    const details = el('small', {}, showTime(message.sent))
    if (mine) {
      const read = message.id <= readByAll
      details.append(' ', el('span', { className: read ? 'read' : '', title: t(read ? 'read' : 'sent'), ariaLabel: t(read ? 'read' : 'sent'), role: 'img' }, read ? '✓✓' : '✓'))
    }
    const author = people.find(person => person.id === message.user_id)
    return el('div', { className: mine ? 'message mine' : 'message' },
      ...(!mine && people.length > 1 ? [el('strong', {}, nameOf(author))] : []), message.text, details)
  }))
  if (atEnd) box.scrollTop = box.scrollHeight
}

// data

async function loadConversations() {
  user = await api('GET', 'me')
  conversations = await api('GET', 'conversations')
}

async function open(id) {
  try {
    const page = await api('GET', `conversations/${id}/messages`)
    openId = id
    messages = page.messages
    more = page.more
    show()
    $('#messages').scrollTop = $('#messages').scrollHeight
    markRead()
    $('#write input').focus()
  } catch (error) {
    showError(error)
  }
}

function markRead() {
  if (current()?.unread && !document.hidden && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'read', conversation: openId }))
  }
}

// real time

const events = {
  message({ message }) {
    const conversation = conversations.find(item => item.id === message.conversation_id)
    if (!conversation) return events.conversations()
    conversation.last = message
    if (message.user_id !== user.id) conversation.unread++
    if (message.conversation_id === openId) {
      messages.push(message)
      showMessages()
      markRead()
    }
    showConversations()
  },
  read({ conversation, user: reader, last }) {
    const item = conversations.find(other => other.id === conversation)
    if (!item) return
    item.members.find(member => member.id === reader).last_read = last
    if (reader === user.id) item.unread = 0
    showConversations()
    if (conversation === openId) showMessages()
  },
  online({ user: person, online }) {
    for (const item of conversations) for (const member of item.members) if (member.id === person) member.online = online
    show()
  },
  async conversations() {
    try {
      await loadConversations()
      show()
    } catch (error) {
      showError(error)
    }
  },
  error({ error }) {
    showError(new Error(error))
  }
}

function setConnected(connected) {
  $('#offline').hidden = connected
  for (const element of $('#write').elements) element.disabled = !connected
}

function connect() {
  const mine = new WebSocket(location.origin.replace('http', 'ws') + '/socket')
  socket = mine
  mine.onopen = async () => {
    setConnected(true)
    // gets what was missed while it was disconnected
    await events.conversations()
    if (current()) await open(openId)
  }
  mine.onmessage = event => {
    const data = JSON.parse(event.data)
    events[data.type](data)
  }
  mine.onclose = () => {
    if (socket !== mine) return
    setConnected(false)
    setTimeout(async () => {
      if (socket !== mine) return
      try {
        await api('GET', 'me') // if the session ended, this goes back to the login
        connect()
      } catch {
        if (user) mine.onclose()
      }
    }, 2000)
  }
}

function leave() {
  const old = socket
  user = socket = openId = null
  conversations = []
  messages = []
  old?.close()
  show()
}

// buttons

$('#login').onsubmit = async event => {
  event.preventDefault()
  const form = event.target.elements
  $('#login .error').textContent = ''
  try {
    await api('POST', event.submitter.value, { username: form.username.value.trim(), password: form.password.value })
    event.target.reset()
    await loadConversations()
    show()
    connect()
  } catch (error) {
    $('#login .error').textContent = errorText(error)
  }
}

$('#logout').onclick = async () => {
  try {
    await api('POST', 'logout')
    leave()
  } catch (error) {
    showError(error)
  }
}

for (const button of document.querySelectorAll('.language')) {
  button.onclick = () => {
    language = localStorage.language = language === 'pt' ? 'en' : 'pt'
    show()
  }
}

$('#new').onclick = async () => {
  const input = $('#new-dialog input')
  input.value = ''
  if (!await openDialog($('#new-dialog'))) return
  try {
    const { id } = await api('POST', 'conversations', { usernames: input.value.split(',').map(name => name.trim()).filter(Boolean) })
    await loadConversations()
    await open(id)
  } catch (error) {
    showError(error)
  }
}

$('#profile').onclick = async () => {
  const form = $('#profile-dialog form').elements
  form.name.value = user.name
  form.bio.value = user.bio
  if (!await openDialog($('#profile-dialog'))) return
  try {
    await api('PUT', 'me', { name: form.name.value, bio: form.bio.value })
  } catch (error) {
    showError(error)
  }
}

$('#write').onsubmit = event => {
  event.preventDefault()
  const input = $('#write input')
  if (!input.value.trim() || socket?.readyState !== WebSocket.OPEN) return
  socket.send(JSON.stringify({ type: 'send', conversation: openId, text: input.value }))
  input.value = ''
}

$('#older').onclick = async () => {
  try {
    const page = await api('GET', `conversations/${openId}/messages?before=${messages[0].id}`)
    const box = $('#messages')
    const height = box.scrollHeight
    messages = [...page.messages, ...messages]
    more = page.more
    showOpen()
    box.scrollTop = box.scrollHeight - height // stays at the same message
  } catch (error) {
    showError(error)
  }
}

$('#back').onclick = () => {
  openId = null
  show()
}

document.onvisibilitychange = markRead

try {
  await loadConversations()
  show()
  connect()
} catch {
  show()
}
