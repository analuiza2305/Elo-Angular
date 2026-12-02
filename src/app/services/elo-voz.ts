/**
 * A voz da Elô: falar (texto → voz) e ouvir (microfone → texto).
 *
 * FALAR
 * 1. Pede ao nosso Worker (/voz) a voz fofinha: Cartesia (voz de personagem) ou, de reserva, Gemini TTS. Fica guardada na memória: repetir a
 *    mesma frase não gasta cota.
 * 2. Se o Worker não responder a tempo, não tiver mais cota ou não existir, usa a voz do próprio
 *    navegador (speechSynthesis), num tom mais agudo e doce. Depois de uma falha, a sessão inteira
 *    usa a voz do navegador (não fica tentando e atrasando cada resposta).
 *
 * OUVIR
 * Usa o reconhecimento de voz do navegador (SpeechRecognition, pt-BR). Funciona no Chrome, Edge,
 * Safari e no Chrome do Android. No Firefox não existe: o botão do microfone nem aparece.
 */
import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { URL_ASSISTENTE, cabecalhoDeLogin } from './assistente-ia';

export type EstadoVoz = 'parada' | 'preparando' | 'falando';

/** Áudio da voz especial, pronto para tocar. */
interface VozPronta { url: string; agudeza: number; provedor: 'cartesia' | 'gemini'; }

/** Erro do microfone com uma frase pronta para mostrar. */
export class ErroMicrofone extends Error {}

const CHAVE_SEM_GEMINI = 'elo_voz_navegador';
const TEMPO_MAXIMO_GEMINI = 9000;   // ms esperando a voz do Gemini antes de usar a do navegador
const MAX_CARACTERES = 700;
/**
 * Deixa a voz mais aguda e fofinha: toca o áudio um pouquinho mais rápido SEM manter o tom
 * (1.0 = voz original; 1.15 = uns 2 tons acima). O Worker diz quanto usar para cada voz
 * (AGUDEZA_CARTESIA / AGUDEZA_GEMINI no wrangler.toml); este é só o valor se ele não disser.
 */
const AGUDEZA_PADRAO = 1.15;
/** Tom da voz reserva do navegador (0 a 2; 1 = normal). */
const TOM_NAVEGADOR = 1.75;

@Injectable({ providedIn: 'root' })
export class EloVozService {
  private readonly noNavegador = isPlatformBrowser(inject(PLATFORM_ID));

  /** O que a voz está fazendo agora (a Elô mexe o bico quando está 'falando'). */
  readonly estado = signal<EstadoVoz>('parada');
  /** Microfone aberto? */
  readonly ouvindo = signal(false);
  /** O que a pessoa está falando, enquanto fala (aparece no campo de texto). */
  readonly textoParcial = signal('');
  /** Qual voz respondeu por último: a fofinha do Gemini ou a do navegador. */
  readonly vozUsada = signal<'cartesia' | 'gemini' | 'navegador' | ''>('');

  readonly temMicrofone = this.noNavegador && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  readonly temVoz = this.noNavegador && ('speechSynthesis' in window || typeof Audio !== 'undefined');

  private audio?: HTMLAudioElement;
  private audiosGuardados = new Map<string, VozPronta>();   // texto → áudio já baixado
  private reconhecimento: any = null;
  private falaAtual = 0;        // cada fala ganha um número; parar() invalida as anteriores
  private terminarFala?: () => void;

  // ---------------------------------------------------------------- falar

  /** Fala o texto. A promessa termina quando ela acaba de falar (ou se for interrompida). */
  async falar(textoOriginal: string): Promise<void> {
    if (!this.noNavegador) return;
    this.parar();
    const texto = limparParaFalar(textoOriginal);
    if (!texto) return;
    const minhaFala = ++this.falaAtual;
    this.estado.set('preparando');

    let pronta = this.audiosGuardados.get(texto);
    if (!pronta && !this.semGemini()) {
      pronta = await this.buscarVozEspecial(texto).catch((e) => {
        console.warn('Elô: a voz especial não respondeu, usando a voz do navegador.', e?.message || e);
        return undefined;
      });
      if (pronta) this.audiosGuardados.set(texto, pronta);
      else this.marcarSemGemini();
    }
    if (minhaFala !== this.falaAtual) return;   // alguém mandou parar enquanto carregava

    if (pronta) {
      const tocou = await this.tocar(pronta, minhaFala);
      if (tocou) return;
    }
    if (minhaFala !== this.falaAtual) return;
    await this.falarPeloNavegador(texto, minhaFala);
  }

  /** Para de falar na hora. */
  parar() {
    this.falaAtual++;
    if (this.audio) { this.audio.pause(); this.audio.currentTime = 0; }
    try { window.speechSynthesis?.cancel(); } catch { /* sem voz */ }
    this.terminarFala?.();
    this.terminarFala = undefined;
    this.estado.set('parada');
  }

  private semGemini(): boolean {
    try { return sessionStorage.getItem(CHAVE_SEM_GEMINI) === '1'; } catch { return false; }
  }
  private marcarSemGemini() {
    try { sessionStorage.setItem(CHAVE_SEM_GEMINI, '1'); } catch { /* sem storage */ }
  }

  /** Voz especial pelo Worker: Cartesia (personagem) ou Gemini, o Worker decide. */
  private async buscarVozEspecial(texto: string): Promise<VozPronta> {
    const controle = new AbortController();
    const relogio = setTimeout(() => controle.abort(), TEMPO_MAXIMO_GEMINI);
    try {
      const resp = await fetch(`${URL_ASSISTENTE}/voz`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await cabecalhoDeLogin()) },
        body: JSON.stringify({ texto }),
        signal: controle.signal,
      });
      if (!resp.ok || !(resp.headers.get('Content-Type') || '').includes('audio')) throw new Error(String(resp.status));
      const agudeza = Number(resp.headers.get('X-Elo-Agudeza'));
      const provedor = resp.headers.get('X-Elo-Voz') === 'cartesia' ? 'cartesia' : 'gemini';
      return {
        url: URL.createObjectURL(await resp.blob()),
        agudeza: agudeza >= 0.8 && agudeza <= 1.6 ? agudeza : AGUDEZA_PADRAO,
        provedor,
      };
    } finally {
      clearTimeout(relogio);
    }
  }

  private tocar(pronta: VozPronta, minhaFala: number): Promise<boolean> {
    const { url, agudeza, provedor } = pronta;
    return new Promise((resolve) => {
      const audio = this.audio ??= new Audio();
      const fim = (ok: boolean) => {
        audio.onended = audio.onerror = null;
        if (this.terminarFala === acabar) this.terminarFala = undefined;
        if (minhaFala === this.falaAtual) this.estado.set('parada');
        resolve(ok);
      };
      const acabar = () => fim(true);
      this.terminarFala = acabar;
      audio.onended = () => fim(true);
      audio.onerror = () => fim(false);
      audio.src = url;
      // Mais aguda: acelera sem preservar o tom (todos os navegadores modernos aceitam)
      const a = audio as any;
      a.preservesPitch = false; a.mozPreservesPitch = false; a.webkitPreservesPitch = false;
      audio.defaultPlaybackRate = agudeza;
      audio.playbackRate = agudeza;
      audio.play().then(() => {
        if (minhaFala !== this.falaAtual) { audio.pause(); return; }
        this.estado.set('falando');
        this.vozUsada.set(provedor);
        console.info(`Elô: falando com a voz ${provedor === 'cartesia' ? 'da Cartesia' : 'do Gemini'} (agudeza ${agudeza}).`);
      }).catch(() => fim(false));   // navegador bloqueou o som (sem toque antes) ou formato estranho
    });
  }

  private async falarPeloNavegador(texto: string, minhaFala: number): Promise<void> {
    const synth = window.speechSynthesis;
    if (!synth) { this.estado.set('parada'); return; }
    const voz = await escolherVozFofa();
    // O Chrome corta falas longas no meio: fala frase por frase.
    const frases = texto.match(/[^.!?…]+[.!?…]*/g)?.map((f) => f.trim()).filter(Boolean) ?? [texto];

    await new Promise<void>((resolve) => {
      let i = 0;
      const acabar = () => { if (this.terminarFala === acabar) this.terminarFala = undefined; resolve(); };
      this.terminarFala = acabar;
      const proxima = () => {
        if (minhaFala !== this.falaAtual) return acabar();
        if (i >= frases.length) { this.estado.set('parada'); return acabar(); }
        const u = new SpeechSynthesisUtterance(frases[i++]);
        u.lang = 'pt-BR';
        if (voz) u.voice = voz;
        u.pitch = TOM_NAVEGADOR;   // mais agudinha = mais fofa
        u.rate = 1.05;
        u.volume = 1;
        u.onend = proxima;
        u.onerror = proxima;
        synth.speak(u);
      };
      this.estado.set('falando');
      this.vozUsada.set('navegador');
      console.info('Elô: falando com a voz do navegador:', voz?.name || '(padrão)');
      proxima();
    });
  }

  // ---------------------------------------------------------------- ouvir

  /**
   * Abre o microfone e devolve o que a pessoa falou (ou null se ficou em silêncio).
   * Lança ErroMicrofone com uma frase amigável se não tiver permissão ou microfone.
   */
  ouvir(): Promise<string | null> {
    if (!this.temMicrofone) return Promise.reject(new ErroMicrofone('Este navegador não entende voz. Tente no Chrome, no Edge ou no Safari.'));
    this.parar();            // se ela estava falando, cala para ouvir
    this.pararDeOuvir();

    return new Promise((resolve, reject) => {
      const Rec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      const rec = new Rec();
      this.reconhecimento = rec;
      rec.lang = 'pt-BR';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      let final = '';
      let erro: ErroMicrofone | null = null;
      this.textoParcial.set('');

      rec.onstart = () => this.ouvindo.set(true);
      rec.onresult = (ev: any) => {
        let parcial = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) final += r[0].transcript;
          else parcial += r[0].transcript;
        }
        this.textoParcial.set((final + ' ' + parcial).trim());
      };
      rec.onerror = (ev: any) => {
        const tipo = ev?.error || '';
        if (tipo === 'not-allowed' || tipo === 'service-not-allowed') {
          erro = new ErroMicrofone('Preciso da sua permissão para usar o microfone. Toque no cadeado ao lado do endereço do site e libere o microfone.');
        } else if (tipo === 'audio-capture') {
          erro = new ErroMicrofone('Não encontrei um microfone neste aparelho.');
        } else if (tipo === 'network') {
          erro = new ErroMicrofone('Sem internet, não consigo entender a voz. Pode escrever?');
        }
        // 'no-speech' e 'aborted' não são erro: só silêncio ou parada
      };
      rec.onend = () => {
        this.ouvindo.set(false);
        if (this.reconhecimento === rec) this.reconhecimento = null;
        const texto = final.trim();
        this.textoParcial.set('');
        if (erro) reject(erro);
        else resolve(texto || null);
      };
      try { rec.start(); } catch { this.ouvindo.set(false); resolve(null); }
    });
  }

  pararDeOuvir() {
    try { this.reconhecimento?.stop(); } catch { /* já parou */ }
  }

  /** Corta o microfone sem esperar o que foi falado (ex.: fechou a janela). */
  cancelarOuvir() {
    try { this.reconhecimento?.abort(); } catch { /* já parou */ }
    this.reconhecimento = null;
    this.ouvindo.set(false);
    this.textoParcial.set('');
  }
}

/** Tira emojis, marcações, endereços de site e símbolos que a voz leria de um jeito estranho. */
export function limparParaFalar(txt: string): string {
  return String(txt || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/cvv\.org\.br/gi, 'cvv ponto org ponto br')
    .replace(/[*_#`>~|]/g, '')
    .replace(/[•·]/g, ', ')
    .replace(/\p{Extended_Pictographic}|️|‍/gu, '')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\.\s*\./g, '.')
    .replace(/,\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CARACTERES);
}

/** Prefere uma voz feminina em português do Brasil (os nomes mudam de sistema para sistema). */
let vozEscolhida: SpeechSynthesisVoice | null | undefined;
async function escolherVozFofa(): Promise<SpeechSynthesisVoice | null> {
  if (vozEscolhida !== undefined) return vozEscolhida;
  const synth = window.speechSynthesis;
  let vozes = synth.getVoices();
  if (!vozes.length) {
    // As vozes chegam depois no Chrome
    await new Promise<void>((r) => {
      const t = setTimeout(r, 1200);
      synth.addEventListener('voiceschanged', () => { clearTimeout(t); r(); }, { once: true });
    });
    vozes = synth.getVoices();
  }
  // Vozes masculinas conhecidas (Windows, Edge, Mac, Android) ficam de fora
  const masculinas = /daniel|antonio|antônio|ricardo|felipe|heitor|fabio|fábio|donato|humberto|julio|júlio|valerio|valério|nicolau|leonardo|male\b|masculin/i;
  const pt = vozes.filter((v) => /^pt[-_]BR/i.test(v.lang) && !masculinas.test(v.name));
  const femininas = /francisca|luciana|maria|thalita|leticia|letícia|vitoria|vitória|camila|fernanda|joana|brenda|elza|giovanna|leila|manuela|yara|female|feminina|google português/i;
  vozEscolhida =
    pt.find((v) => femininas.test(v.name) && /online|natural|neural/i.test(v.name)) ||
    pt.find((v) => femininas.test(v.name)) ||
    pt[0] ||
    vozes.find((v) => /^pt/i.test(v.lang) && !masculinas.test(v.name)) ||
    null;
  return vozEscolhida;
}
