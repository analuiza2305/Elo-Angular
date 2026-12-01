/**
 * Cloudflare Worker (plano gratuito) da Elô, a assistente virtual do Elo Materno.
 *
 * Por que existe: a chave do Gemini não pode ficar no Angular (qualquer pessoa veria no navegador).
 * Então o site manda a pergunta para cá, e só este Worker conhece a chave.
 *
 * Dois endereços:
 *   POST /      → responde uma pergunta (texto)          { mensagens, publico, pagina } → { resposta }
 *   POST /voz   → transforma a resposta em voz fofinha    { texto } → áudio WAV
 *
 * Fluxo de cada pedido:
 * 1. Confere se veio do nosso site (CORS / ALLOWED_ORIGINS).
 * 2. Descobre quem é: com login (ID token do Firebase) conta por pessoa; sem login é "visitante"
 *    e conta pelo IP, com limite menor.
 * 3. Confere o limite diário (protege a cota grátis).
 * 4. Limpa e encurta o texto (sem CPF, e-mail e telefone) e chama o Gemini.
 *
 * Se o Gemini estiver fora do ar ou a cota acabar, devolve { code: 'indisponivel' } e o site
 * responde pelas perguntas frequentes (texto) ou pela voz do próprio navegador (voz).
 */
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { ESTILO_DA_VOZ, PUBLICOS, Publico, instrucoesPara } from './conhecimento';
import { RESPOSTA_RESTRITA, pareceAtaque, pedeAlgoRestrito, respostaVazaAlgo } from './protecao';

export interface Env {
  FIREBASE_PROJECT_ID: string;
  ALLOWED_ORIGINS: string;
  GEMINI_MODELO: string;
  GEMINI_MODELO_VOZ?: string;
  GEMINI_VOZ?: string;
  LIMITE_DIARIO: string;
  LIMITE_VISITANTE?: string;
  LIMITE_VOZ_DIARIO?: string;
  LIMITE_VOZ_VISITANTE?: string;
  /** Chave das RESPOSTAS em texto. Segredo: npx wrangler secret put GEMINI_API_KEY */
  GEMINI_API_KEY: string;
  /** Chave só da VOZ (opcional). Segredo: npx wrangler secret put GEMINI_API_KEY_VOZ
   *  Se não existir, a voz usa a GEMINI_API_KEY. Com duas chaves (duas contas do Google),
   *  cada uma tem a sua própria cota grátis: uma cuida do texto e a outra da voz. */
  GEMINI_API_KEY_VOZ?: string;
}

/** 'mae' é o nome antigo de quem pergunta; continua aceito para não quebrar conversas salvas. */
interface Mensagem { autor: 'usuario' | 'assistente'; texto: string; }

const GOOGLE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

const MAX_MENSAGENS = 8;        // só o fim da conversa vai para a IA
const MAX_CARACTERES = 600;     // por mensagem
const MAX_CARACTERES_VOZ = 700; // texto lido em voz alta

class ErroApi extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/**
 * Contadores simples por dia, na memória do Worker.
 * É "melhor esforço": a Cloudflare pode reiniciar o Worker e zerar a conta. Para o projeto
 * isso basta, porque o site também conta do lado da pessoa e o Gemini tem o próprio limite.
 */
const usoDoDia = new Map<string, { dia: string; total: number }>();

function hoje() { return new Date().toISOString().slice(0, 10); }

function conferirLimite(chave: string, limite: number, mensagem: string) {
  const uso = usoDoDia.get(chave);
  const total = uso && uso.dia === hoje() ? uso.total : 0;
  if (total >= limite) throw new ErroApi(429, 'limite', mensagem);
  return total;
}

function contar(chave: string, totalAntes: number) {
  usoDoDia.set(chave, { dia: hoje(), total: totalAntes + 1 });
  // não deixa o mapa crescer para sempre
  if (usoDoDia.size > 5000) {
    for (const [k, v] of usoDoDia) if (v.dia !== hoje()) usoDoDia.delete(k);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origem = request.headers.get('Origin') || '';
    const permitidas = env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean);
    const cors: Record<string, string> = {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    if (permitidas.includes(origem)) cors['Access-Control-Allow-Origin'] = origem;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const responder = (status: number, corpo: unknown) =>
      new Response(JSON.stringify(corpo), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });

    try {
      if (request.method !== 'POST') throw new ErroApi(405, 'method-not-allowed', 'Use POST.');
      if (!permitidas.includes(origem)) throw new ErroApi(403, 'permission-denied', 'Origem não permitida.');

      const caminho = new URL(request.url).pathname.replace(/\/+$/, '');
      const quem = await identificar(request, env);

      if (caminho === '/voz') {
        const audio = await gerarVoz(request, env, quem, ctx);
        return new Response(audio, {
          status: 200,
          headers: { ...cors, 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=86400' },
        });
      }
      return responder(200, await responderPergunta(request, env, quem));
    } catch (e: any) {
      if (e instanceof ErroApi) return responder(e.status, { code: e.code, message: e.message });
      console.error(e);
      return responder(503, { code: 'indisponivel', message: 'A Elô está indisponível agora.' });
    }
  },
};

// ------------------------------------------------------------------
// Quem está pedindo
// ------------------------------------------------------------------
interface Quem { chave: string; logado: boolean; }

async function identificar(request: Request, env: Env): Promise<Quem> {
  const idToken = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!idToken) {
    // Visitante: conta pelo IP (a Cloudflare sempre manda esse cabeçalho)
    const ip = request.headers.get('CF-Connecting-IP') || 'desconhecido';
    return { chave: `ip:${ip}`, logado: false };
  }
  try {
    const { payload } = await jwtVerify(idToken, GOOGLE_JWKS, {
      issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
      audience: env.FIREBASE_PROJECT_ID,
    });
    return { chave: `uid:${payload.sub}`, logado: true };
  } catch {
    throw new ErroApi(401, 'unauthenticated', 'Sua sessão expirou. Entre de novo.');
  }
}

// ------------------------------------------------------------------
// Texto
// ------------------------------------------------------------------
async function responderPergunta(request: Request, env: Env, quem: Quem) {
  // 1. Limite diário (visitante tem limite menor)
  const limite = quem.logado ? Number(env.LIMITE_DIARIO) || 30 : Number(env.LIMITE_VISITANTE) || 10;
  const chaveUso = `texto:${quem.chave}`;
  const total = conferirLimite(chaveUso, limite,
    quem.logado ? `Você já fez ${limite} perguntas hoje. Amanhã a Elô volta!` : 'Por hoje é só! Entre na sua conta para continuar conversando com a Elô.');

  // 2. Conversa: valida, corta e esconde dados pessoais óbvios
  const corpo: any = await request.json().catch(() => ({}));
  const historico: Mensagem[] = (Array.isArray(corpo?.mensagens) ? corpo.mensagens : [])
    .filter((m: any) => m && ['mae', 'usuario', 'assistente'].includes(m.autor) && typeof m.texto === 'string')
    .slice(-MAX_MENSAGENS)
    .map((m: any) => ({
      autor: m.autor === 'assistente' ? 'assistente' : 'usuario',
      texto: esconderDadosPessoais(m.texto.slice(0, MAX_CARACTERES)),
    }));
  if (!historico.length || historico[historico.length - 1].autor !== 'usuario') {
    throw new ErroApi(400, 'invalid-argument', 'Mande uma pergunta.');
  }

  // Proteção 1: pergunta sobre a área restrita ou com cara de ataque nem chega ao Gemini
  const ultima = historico[historico.length - 1].texto;
  if (pedeAlgoRestrito(ultima) || pareceAtaque(ultima)) {
    return { resposta: RESPOSTA_RESTRITA, restrita: true };
  }
  // Mensagens antigas da conversa com ataque ou assunto restrito (ou "respostas" forjadas) saem do histórico
  const conversa = historico.filter((m) =>
    !pedeAlgoRestrito(m.texto) && !pareceAtaque(m.texto) && !(m.autor === 'assistente' && respostaVazaAlgo(m.texto)));
  while (conversa.length && conversa[0].autor === 'assistente') conversa.shift();   // começa sempre pela pessoa

  // Sem login é sempre visitante (ninguém "vira" adm só dizendo que é)
  const pedido = String(corpo?.publico || '') as Publico;
  const publico: Publico = !quem.logado ? 'visitante' : PUBLICOS.includes(pedido) && pedido !== 'visitante' ? pedido : 'mae';
  let pagina = typeof corpo?.pagina === 'string' ? corpo.pagina.replace(/[^\w\s/À-ú-]/g, '').slice(0, 60) : '';
  if (pedeAlgoRestrito(pagina) || pareceAtaque(pagina)) pagina = '';

  // 3. Pergunta ao Gemini
  if (!env.GEMINI_API_KEY) throw new ErroApi(503, 'indisponivel', 'Chave do Gemini não configurada.');
  const modelo = env.GEMINI_MODELO || 'gemini-flash-latest';
  const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instrucoesPara(publico, pagina) }] },
      contents: conversa.map((m) => ({ role: m.autor === 'usuario' ? 'user' : 'model', parts: [{ text: m.texto }] })),
      generationConfig: { temperature: 0.3, maxOutputTokens: 400 },
    }),
  });

  if (!resp.ok) {
    // 429 = cota grátis acabou; outros = fora do ar ou modelo errado. Em todos, o site usa o FAQ.
    console.warn('Gemini respondeu', resp.status, (await resp.text()).slice(0, 300));
    throw new ErroApi(503, 'indisponivel', 'A Elô está indisponível agora.');
  }
  const dados: any = await resp.json();
  const texto = (dados?.candidates?.[0]?.content?.parts || [])
    .map((p: any) => p?.text || '').join('').trim();
  if (!texto) throw new ErroApi(503, 'indisponivel', 'A Elô não conseguiu responder.');

  contar(chaveUso, total);
  // Proteção 2: se mesmo assim a resposta citar algo restrito ou pedaços das instruções, troca
  if (respostaVazaAlgo(texto)) return { resposta: RESPOSTA_RESTRITA, restrita: true };
  return { resposta: texto.slice(0, 2000), restantesHoje: limite - total - 1 };
}

// ------------------------------------------------------------------
// Voz (Gemini TTS)
// ------------------------------------------------------------------
/**
 * Os modelos de voz do Gemini mudam de nome com frequência. Tentamos o do wrangler.toml e,
 * se ele não existir mais, os conhecidos abaixo. Cada um aceita um formato de pedido um pouco
 * diferente, então tentamos o formato novo e o antigo.
 */
const MODELOS_VOZ_RESERVA = ['gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview', 'gemini-2.5-flash-preview-tts'];

async function gerarVoz(request: Request, env: Env, quem: Quem, ctx: ExecutionContext): Promise<ArrayBuffer> {
  const corpo: any = await request.json().catch(() => ({}));
  const texto = limparParaVoz(String(corpo?.texto || '')).slice(0, MAX_CARACTERES_VOZ);
  if (!texto) throw new ErroApi(400, 'invalid-argument', 'Mande um texto.');
  const chaveVoz = env.GEMINI_API_KEY_VOZ || env.GEMINI_API_KEY;
  if (!chaveVoz) throw new ErroApi(503, 'indisponivel', 'Chave do Gemini não configurada.');

  const voz = env.GEMINI_VOZ || 'Zephyr';

  // Mesma frase de novo (boas-vindas, respostas frequentes)? Usa o áudio guardado e não gasta cota.
  const cache = (caches as any).default as Cache | undefined;
  const chaveCache = new Request(`https://cache.elo-voz/${voz}/${await resumo(texto + ESTILO_DA_VOZ)}`);
  const guardado = await cache?.match(chaveCache).catch(() => undefined);
  if (guardado) return guardado.arrayBuffer();

  const limite = quem.logado ? Number(env.LIMITE_VOZ_DIARIO) || 25 : Number(env.LIMITE_VOZ_VISITANTE) || 5;
  const chaveUso = `voz:${quem.chave}`;
  const total = conferirLimite(chaveUso, limite, 'A voz especial da Elô descansou por hoje.');

  const modelos = [env.GEMINI_MODELO_VOZ, ...MODELOS_VOZ_RESERVA].filter((m, i, l): m is string => !!m && l.indexOf(m) === i);
  for (const modelo of modelos) {
    for (const formato of ['novo', 'antigo'] as const) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': chaveVoz },
        body: JSON.stringify(pedidoDeVoz(formato, texto, voz)),
      });
      if (r.status === 429) {
        // Cota grátis da voz acabou: nem adianta tentar outro modelo. O site usa a voz do navegador.
        console.warn('Gemini TTS sem cota', modelo);
        throw new ErroApi(503, 'indisponivel', 'Voz indisponível agora.');
      }
      if (!r.ok) {
        console.warn('Gemini TTS', modelo, formato, r.status, (await r.text()).slice(0, 200));
        if (r.status === 404) break;   // modelo não existe: pula para o próximo
        continue;                      // formato errado: tenta o outro formato
      }
      const dados: any = await r.json();
      const parte = (dados?.candidates?.[0]?.content?.parts || []).find((p: any) => p?.inlineData?.data || p?.inline_data?.data);
      const inline = parte?.inlineData || parte?.inline_data;
      if (!inline?.data) continue;

      const wav = paraWav(base64ParaBytes(inline.data), String(inline.mimeType || inline.mime_type || ''));
      contar(chaveUso, total);
      if (cache) {
        ctx.waitUntil(cache.put(chaveCache, new Response(wav.slice(0), {
          headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'public, max-age=2592000' },
        })).catch(() => {}));
      }
      return wav;
    }
  }
  throw new ErroApi(503, 'indisponivel', 'Voz indisponível agora.');
}

function pedidoDeVoz(formato: 'novo' | 'antigo', texto: string, voz: string) {
  if (formato === 'novo') {
    // Gemini 3.x TTS: o texto vai puro e o "jeito de falar" vai em speech_metadata.style
    return {
      contents: [{ role: 'user', parts: [{ text: texto, speech_metadata: { style: ESTILO_DA_VOZ } }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: voz } } },
    };
  }
  // Gemini 2.5 TTS: o jeito de falar vai escrito antes do texto
  return {
    contents: [{ role: 'user', parts: [{ text: `${ESTILO_DA_VOZ}\n\n${texto}` }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voz } } },
    },
  };
}

/** Tira emojis, marcações e símbolos que a voz leria de um jeito estranho. */
function limparParaVoz(txt: string): string {
  return esconderDadosPessoais(txt)
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#`>~|]/g, '')
    .replace(/[•·]/g, ', ')
    .replace(/\p{Extended_Pictographic}|️/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function base64ParaBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** O Gemini devolve WAV pronto (modelos novos) ou PCM cru de 16 bits (modelos 2.5). Sai sempre WAV. */
function paraWav(bytes: Uint8Array, mime: string): ArrayBuffer {
  const jaEWav = bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF';
  if (jaEWav) return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  const taxa = Number(/rate=(\d+)/i.exec(mime)?.[1]) || 24000;
  const canais = 1, bits = 16;
  const cab = new DataView(new ArrayBuffer(44));
  const escrever = (pos: number, s: string) => { for (let i = 0; i < s.length; i++) cab.setUint8(pos + i, s.charCodeAt(i)); };
  escrever(0, 'RIFF'); cab.setUint32(4, 36 + bytes.length, true); escrever(8, 'WAVE');
  escrever(12, 'fmt '); cab.setUint32(16, 16, true); cab.setUint16(20, 1, true); cab.setUint16(22, canais, true);
  cab.setUint32(24, taxa, true); cab.setUint32(28, taxa * canais * bits / 8, true);
  cab.setUint16(32, canais * bits / 8, true); cab.setUint16(34, bits, true);
  escrever(36, 'data'); cab.setUint32(40, bytes.length, true);

  const wav = new Uint8Array(44 + bytes.length);
  wav.set(new Uint8Array(cab.buffer), 0);
  wav.set(bytes, 44);
  return wav.buffer;
}

async function resumo(txt: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Tira CPF, telefone e e-mail antes de mandar para a IA (no plano grátis o Google pode usar os textos). */
function esconderDadosPessoais(txt: string): string {
  return txt
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF removido]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[e-mail removido]')
    .replace(/(\(?\d{2}\)?\s?)?9?\d{4}[-\s]?\d{4}\b/g, '[telefone removido]');
}
