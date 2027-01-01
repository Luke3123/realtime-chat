# Chat em tempo real

[English](README.md)

Chat com contas, perfis, conversas privadas e grupos. As mensagens chegam na hora com WebSocket, e dá para ver quem está online e se a mensagem foi lida.

![Captura de tela](screenshot-pt.png)

## Como rodar

Precisa do [Node.js](https://nodejs.org) 24 ou mais novo.

```
git clone https://github.com/lukasscruzz/realtime-chat.git
cd realtime-chat
npm install
npm start
```

Abra http://localhost:3001 e crie uma conta. Para conversar com você mesmo, abra uma janela anônima e crie outra.

## Testes

```
npm test
```

## Como funciona

O servidor usa Express, `ws` e o SQLite que já vem no Node. A página é JavaScript puro, em `public`.

Login, conversas e mensagens antigas usam requisições normais. Mensagens novas, leitura e status online passam pelo WebSocket. O servidor sempre confere se a pessoa está na conversa. Se a conexão cair, a página tenta de novo e busca o que perdeu.

✓ é enviada e ✓✓ é lida (em grupos, por todos).

As mensagens não são criptografadas no banco, e ele só aceita conexões do seu próprio computador. Para colocar na internet precisaria de HTTPS.

Lucas Freitas da Cruz
