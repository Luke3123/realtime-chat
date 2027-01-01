# Real-time chat

[Português](README.pt-BR.md)

Chat with accounts, profiles, private conversations and groups. The messages arrive instantly with WebSocket, and you can see who is online and if the message was read.

![Screenshot](screenshot-en.png)

## How to run

You need [Node.js](https://nodejs.org) 24 or newer.

```
git clone https://github.com/lukasscruzz/realtime-chat.git
cd realtime-chat
npm install
npm start
```

Open http://localhost:3001 and create an account. To talk to yourself, open a private window and create another one.

## Tests

```
npm test
```

## How it works

The server uses Express, `ws` and the SQLite that comes with Node. The page is plain JavaScript, in `public`.

Login, conversations and old messages use normal requests. New messages, read and online status go through the WebSocket. The server always checks if the person is in the conversation. If the connection drops, the page tries again and gets what it missed.

✓ is sent and ✓✓ is read (in groups, by everyone).

The messages are not encrypted in the database, and it only accepts connections from your own computer. To put it on the internet it would need HTTPS.

Lucas Freitas da Cruz
