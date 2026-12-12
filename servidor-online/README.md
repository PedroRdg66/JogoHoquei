# Hóquei em Patins · servidor online próprio

Este pacote põe o jogo a funcionar no **teu site**, sem depender do claude.ai.
Inclui o servidor (salas 1v1, salas abertas e ranking) e o jogo já ligado a ele.

## O que faz
- **1V1 Online:** um cria a sala (código de 5 números), o outro entra com o código ou pela lista de **Salas abertas**.
- **Ranking:** vitórias online, golos, assistências e overall. Fica guardado em `data.json`.
- O servidor também entrega o jogo (`public/index.html`), por isso precisas de um único serviço.

## Testar no teu computador (2 minutos)
1. Instala o [Node.js](https://nodejs.org) 18 ou mais recente.
2. Nesta pasta, corre:
   ```
   npm install
   npm start
   ```
3. Abre `http://localhost:8080` em dois separadores (ou em dois computadores da mesma rede, com `http://IP-DO-PC:8080`).
4. Num: **1V1 Online → Criar sala**. No outro: **Entrar com código** ou **Salas abertas**.

## Pôr online (para jogares com amigos)
Precisas de um sítio que corra Node.js e dê **HTTPS** (o jogo usa `wss://`).

**Opção fácil: Render, Railway ou Fly.io**
1. Cria um repositório no GitHub com o conteúdo desta pasta (sem `node_modules`).
2. No serviço escolhido, cria um "Web Service" a partir do repositório.
   - Build: `npm install`
   - Start: `npm start`
3. Depois de publicado, abre o endereço que te deram (por exemplo `https://hoquei.onrender.com`) e partilha-o com os amigos.
4. Para o ranking não se perder quando o serviço reinicia, liga um disco persistente e define `DATA_FILE=/caminho/do/disco/data.json`. Em planos gratuitos sem disco, o ranking pode ser apagado.

**Opção VPS (o teu próprio servidor)**
1. Copia esta pasta, corre `npm install` e `npm start` (ou usa `pm2 start server.js`).
2. Põe o [Caddy](https://caddyserver.com) à frente, que trata do HTTPS e dos WebSockets sozinho:
   ```
   hoquei.meusite.pt {
       reverse_proxy localhost:8080
   }
   ```

## Se o jogo estiver noutro site
Se alojares só o `index.html` num site estático e o servidor noutro endereço, acrescenta esta linha no início do `<head>` do `index.html`:
```html
<script>window.HP_SERVER='wss://hoquei.meusite.pt'</script>
```
Para testar sem mexer no ficheiro, abre `index.html?server=wss://hoquei.meusite.pt`.

## Variáveis (opcionais)
| Variável | O que faz | Por defeito |
|---|---|---|
| `PORT` | Porta do servidor | `8080` |
| `DATA_FILE` | Onde guarda o ranking | `./data.json` |
| `ORIGINS` | Sites autorizados a ligar-se, separados por vírgula (ex.: `https://meusite.pt`) | qualquer |

## Limites e segurança
- Cada pessoa recebe uma identidade anónima guardada no navegador; só pode alterar o seu próprio registo no ranking.
- O servidor limita o tamanho e a frequência das mensagens e as salas a 8 pessoas.
- O jogo é simulado no computador de quem cria a sala. É suficiente para jogar com amigos, mas não impede batota; o ranking não é à prova de batota.
- Verifica o estado em `/health`.
