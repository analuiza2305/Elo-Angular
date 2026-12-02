# Assistente virtual "Elo" (Cloudflare Worker + Gemini, sem custo)

Este Worker é o "meio de campo" entre o site e a IA do Google (Gemini).
A chave do Gemini fica guardada só aqui, nunca no Angular.

```
Mãe digita no site ──► Worker (confere login e limite) ──► Gemini ──► resposta volta para o site
                                  │
                                  └── se falhar: o site responde pelas perguntas frequentes
```

## Publicar (uma vez só)

1. **Criar a chave grátis do Gemini**
   - Entre em https://aistudio.google.com com uma conta Google do grupo.
   - Clique em **Get API key** → **Create API key**. Copie a chave (começa com `AIza...`).
   - Não precisa cadastrar cartão. Não cole essa chave em nenhum arquivo do projeto.

2. **Instalar as dependências** (no terminal do VS Code):
   ```powershell
   cd assistente-ia
   npm install
   ```

3. **Entrar na Cloudflare** (a mesma conta do Worker da videochamada):
   ```powershell
   npx wrangler login
   ```

4. **Guardar a chave como segredo** (ele pede para colar a chave):
   ```powershell
   npx wrangler secret put GEMINI_API_KEY
   ```

5. **Publicar**:
   ```powershell
   npm run deploy
   ```
   No fim aparece o endereço, algo como `https://elo-materno-assistente.elomaterno.workers.dev`.
   Ele precisa ser igual ao `URL_ASSISTENTE` em `src/app/services/assistente-ia.ts`.
   Se for diferente, troque lá.

## Testar

- Rode o site (`ng serve`), entre como mãe, vá em **Meu perfil → Ajuda para usar o site →
  Assistente virtual (IA)**. O botão "Dúvidas? Fale com a Elo" aparece no canto de baixo.
- Se a resposta vier com "Resposta das perguntas frequentes", o Worker não respondeu.
  Veja o motivo com:
  ```powershell
  npx wrangler tail
  ```
  (mostra os erros ao vivo enquanto você testa)

## Mudar o que a Elo sabe

Tudo o que ela sabe sobre o site está em `src/conhecimento.ts`.
Mudou uma tela? Atualize o texto e rode `npm run deploy` de novo.

## Configurações (wrangler.toml)

| Nome | Para que serve |
|---|---|
| `ALLOWED_ORIGINS` | Sites que podem usar o assistente. Se o endereço do site mudar, adicione aqui. |
| `GEMINI_MODELO` | Modelo do Gemini. Se der erro de modelo, troque pelo nome que aparece no AI Studio. |
| `LIMITE_DIARIO` | Perguntas por mãe por dia (protege a cota grátis). |

## Cuidados

- No plano grátis, o Google pode usar os textos para melhorar os produtos dele. Por isso:
  o Worker apaga CPF, e-mail e telefone antes de enviar, o site avisa a mãe para não escrever
  dados pessoais e mensagens de crise nem chegam a sair do celular (o site responde na hora com CVV 188).
- A Elo só explica como usar o site. Não dá orientação psicológica, jurídica nem médica.

## Voz da Elô (dez/2026)

A Elô agora aparece em **todas as telas, para todos os públicos** (mães, psicólogas, advogadas,
parceiros, administradores e visitantes sem login) e também **fala e ouve**.

```
Pergunta (texto ou microfone) ──► POST /      ──► Gemini (texto)  ──► resposta
Resposta                       ──► POST /voz   ──► Gemini TTS      ──► áudio WAV com voz fofinha
                                       │
                                       └── se falhar ou acabar a cota: voz do próprio navegador
```

- **Visitante** (sem login) também pode perguntar, com limite menor, contado pelo IP.
- A **voz** usa o modelo `GEMINI_MODELO_VOZ` e a voz `GEMINI_VOZ` (padrão "Leda", jovem).
  Para testar outras vozes, troque no `wrangler.toml` (ex.: "Achernar", "Autonoe") e publique de novo.
- A cota grátis de voz do Gemini é pequena. Por isso há `LIMITE_VOZ_DIARIO` e, quando acaba,
  o site usa a voz do navegador (mais aguda e doce) sem a pessoa perceber erro nenhum.
- O microfone usa o reconhecimento de voz do navegador (Chrome, Edge, Safari, Chrome do Android).
  No Firefox o botão do microfone não aparece.

Depois de mudar qualquer coisa aqui: `npm run deploy`.

## Duas chaves: uma para o texto, outra para a voz

Cada chave do Gemini (de contas Google diferentes) tem a própria cota grátis. Assim dá para dividir:

| Segredo | Usado para |
|---|---|
| `GEMINI_API_KEY` | respostas em texto |
| `GEMINI_API_KEY_VOZ` | voz da Elô (se não existir, a voz usa a `GEMINI_API_KEY`) |

```powershell
npx wrangler secret put GEMINI_API_KEY       # cola a chave do texto
npx wrangler secret put GEMINI_API_KEY_VOZ   # cola a chave da voz
npm run deploy
```
Os dois segredos ficam no MESMO Worker (na conta Cloudflare que publica). As chaves nunca vão para o GitHub.

## Voz de personagem (Cartesia)

Ordem da voz da Elô: **Cartesia** (principal) → **Gemini TTS** (reserva) → **voz do navegador**.

1. Crie a conta grátis em https://play.cartesia.ai (sem cartão).
2. Em **API Keys**, crie uma chave e guarde no Worker (não cole em arquivo nenhum):
   ```powershell
   npx wrangler secret put CARTESIA_API_KEY
   ```
3. Em **Voices**, filtre por português e escolha uma voz bem fininha. Copie o ID e cole em
   `CARTESIA_VOZ_ID` no `wrangler.toml`.
4. `npm run deploy`

Ajustes no `wrangler.toml`: `CARTESIA_VELOCIDADE` (0.6 a 1.5), `CARTESIA_EMOCAO` ("happy", "content"…)
e `AGUDEZA_CARTESIA` (o site toca o áudio um pouco mais rápido sem manter o tom: 1.1 = mais fininha,
1.2 = bem fininha). Velocidade 0.9 com agudeza 1.1 deixa a voz mais aguda no ritmo normal.
