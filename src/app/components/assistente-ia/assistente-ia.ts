import { Component, DestroyRef, ElementRef, OnDestroy, OnInit, PLATFORM_ID, ViewChild, computed, effect, inject, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';
import { onAuthStateChanged, Unsubscribe } from 'firebase/auth';
import { auth } from '../../core/firebase';
import {
  AssistenteIndisponivel, BOAS_VINDAS, LIMITE_DIARIO_LOCAL, LIMITE_VISITANTE_LOCAL, LimiteAtingido, MensagemAssistente,
  SUGESTOES, contarUso, linkCitado, pareceCrise, perguntarParaIa, respostaDeApoio, responderPeloFaq, usoDeHoje,
} from '../../services/assistente-ia';
import { PublicoElo, nomeDaTela, publicoDaConta, publicoPelaRota } from '../../services/elo-publico';
import { EloVozService, ErroMicrofone } from '../../services/elo-voz';
import { RESPOSTA_RESTRITA, pareceAtaque, pedeAlgoRestrito } from '../../services/elo-protecao';
import { EloCorujaComponent, ExpressaoElo } from '../elo-coruja/elo-coruja';

/** Telas onde a Elô não aparece (a videochamada é tela cheia e usa o microfone). */
const ROTAS_SEM_ELO = new Set(['videochamada']);

/**
 * A Elô (coruja mascote) em TODAS as telas e para TODOS os públicos:
 * mães, psicólogas, advogadas, parceiros, administradores e visitantes sem login.
 *
 * - Botão flutuante no canto de baixo à esquerda (o direito é do VLibras).
 * - Dá para esconder: ela fica "espiando" na beirada da tela e volta com um toque.
 * - Responde por texto e por VOZ: microfone, "ler respostas em voz alta" e "modo conversa"
 *   (ela ouve, responde falando e volta a ouvir sozinha).
 * - Fica no app.html (raiz), então acompanha a pessoa ao trocar de página.
 */
@Component({
  selector: 'app-assistente-ia',
  standalone: true,
  imports: [EloCorujaComponent],
  templateUrl: './assistente-ia.html',
  styleUrls: ['./assistente-ia.css'],
  host: {
    '[class.escondida]': 'escondida()',
    '[class.aberta]': 'aberto()',
    '[class.publico-painel]': "publico() !== 'mae' && publico() !== 'visitante'",
  },
})
export class AssistenteIaComponent implements OnInit, OnDestroy {
  private router = inject(Router);
  private destroyRef = inject(DestroyRef);
  private noNavegador = isPlatformBrowser(inject(PLATFORM_ID));
  readonly voz = inject(EloVozService);

  @ViewChild('lista') lista?: ElementRef<HTMLDivElement>;
  @ViewChild('campo') campo?: ElementRef<HTMLTextAreaElement>;

  // ---------------------------------------------------------------- estado
  /** Só desenha no navegador (no servidor não há tela nem microfone). */
  private pronta = signal(false);
  private rota = signal('');
  readonly publico = signal<PublicoElo>('visitante');
  readonly visivel = computed(() => this.pronta() && !ROTAS_SEM_ELO.has(this.rota().replace(/^\/+/, '').split(/[/?#]/)[0]));

  escondida = signal(false);
  aberto = signal(false);
  texto = signal('');
  pensando = signal(false);
  mensagens = signal<MensagemAssistente[]>([]);

  /** Lê toda resposta em voz alta (fica salvo no navegador). */
  falarSempre = signal(false);
  /** Ela ouve, responde falando e volta a ouvir sozinha. */
  modoConversa = signal(false);
  /** Recado rápido sobre a voz (ex.: sem permissão do microfone). */
  avisoVoz = signal('');
  /** Qual mensagem está sendo lida agora (o botão "ouvir" vira "parar"). */
  lendo = signal<number | null>(null);

  readonly sugestoes = computed(() => SUGESTOES[this.publico()]);
  readonly textoDoBotao = computed(() => {
    switch (this.publico()) {
      case 'mae': return 'Dúvidas? Fale com a Elô';
      case 'visitante': return 'Oi! Sou a Elô';
      default: return 'Ajuda da Elô';
    }
  });
  readonly statusVoz = computed(() => {
    if (this.voz.ouvindo()) return 'Estou ouvindo…';
    if (this.pensando()) return 'Pensando…';
    if (this.voz.estado() === 'preparando') return 'Preparando minha voz…';
    if (this.voz.estado() === 'falando') return 'Falando…';
    return this.modoConversa() ? 'Modo conversa ligado' : 'online agora';
  });

  /**
   * A conversa fica salva no navegador SEPARADA POR CONTA (elo_assistente_conversa:<uid>),
   * e a de visitante numa chave própria. Some quando fecha a aba ou sai da conta.
   */
  private readonly PREFIXO_CONVERSA = 'elo_assistente_conversa';
  private readonly CHAVE_ESCONDIDA = 'elo_escondida';
  private readonly CHAVE_FALAR = 'elo_falar_respostas';
  private uidAtual: string | null = null;
  private logado = false;
  private pararDeOuvirLogin?: Unsubscribe;
  private silenciosSeguidos = 0;
  private fimAviso?: ReturnType<typeof setTimeout>;

  constructor() {
    // Fechou a janela ou escondeu: para de ouvir e de falar
    effect(() => {
      if (!this.aberto()) {
        this.modoConversa.set(false);
        this.voz.cancelarOuvir();
        this.voz.parar();
      }
    });
    effect(() => { if (this.voz.estado() === 'parada') this.lendo.set(null); });
  }

  ngOnInit() {
    if (!this.noNavegador) return;
    this.pronta.set(true);
    try {
      this.escondida.set(localStorage.getItem(this.CHAVE_ESCONDIDA) === '1');
      this.falarSempre.set(localStorage.getItem(this.CHAVE_FALAR) === '1');
      sessionStorage.removeItem(this.PREFIXO_CONVERSA);   // chave antiga (sem conta)
    } catch { /* sem storage */ }

    this.rota.set(this.router.url);
    this.publico.set(publicoPelaRota(this.router.url, !!auth.currentUser));
    this.router.events
      .pipe(filter((e): e is NavigationEnd => e instanceof NavigationEnd), takeUntilDestroyed(this.destroyRef))
      .subscribe((e) => {
        this.rota.set(e.urlAfterRedirects);
        // Sem conta confirmada pelo banco, a tela é a melhor pista (ex.: adm entrou no /admin)
        if (!this.publicoConfirmado) this.trocarPublico(publicoPelaRota(e.urlAfterRedirects, this.logado));
      });

    // Troca de conta (ou saída) → descobre o público e carrega a conversa só daquela pessoa
    this.pararDeOuvirLogin = onAuthStateChanged(auth, async (user) => {
      const uid = user?.uid ?? null;
      this.logado = !!user;
      if (!uid && this.uidAtual) this.apagarConversasSalvas();   // saiu da conta: não deixa nada para a próxima pessoa
      const trocouConta = uid !== this.uidAtual || !this.mensagens().length;
      this.uidAtual = uid;
      this.publicoConfirmado = false;
      this.trocarPublico(publicoPelaRota(this.router.url, !!user), trocouConta);
      if (trocouConta) this.carregarConversa();

      const daConta = await publicoDaConta(user);
      if (this.uidAtual !== uid) return;   // trocou de conta enquanto lia o banco
      if (daConta) { this.publicoConfirmado = true; this.trocarPublico(daConta); }
    });
  }

  private publicoConfirmado = false;

  ngOnDestroy() {
    this.pararDeOuvirLogin?.();
    this.voz.cancelarOuvir();
    this.voz.parar();
  }

  /** Muda o público e, se a conversa ainda não começou, troca as boas-vindas. */
  private trocarPublico(novo: PublicoElo, forcar = false) {
    if (novo === this.publico() && !forcar) return;
    this.publico.set(novo);
    if (this.mensagens().length <= 1) this.mensagens.set([this.boasVindas()]);
  }

  private boasVindas(): MensagemAssistente {
    return { autor: 'assistente', origem: 'ia', texto: BOAS_VINDAS[this.publico()] };
  }

  private ehBoasVindas(m: MensagemAssistente) {
    return m.autor === 'assistente' && Object.values(BOAS_VINDAS).includes(m.texto);
  }

  private get chaveConversa(): string {
    return `${this.PREFIXO_CONVERSA}:${this.uidAtual ?? 'visitante'}`;
  }

  /** A conversa continua ao trocar de página (some quando fecha a aba ou sai da conta). */
  private carregarConversa() {
    try {
      const salva = JSON.parse(sessionStorage.getItem(this.chaveConversa) || 'null');
      if (Array.isArray(salva) && salva.length) {
        // 'mae' era o nome antigo de quem pergunta
        this.mensagens.set(salva.map((m: any) => ({ ...m, autor: m.autor === 'assistente' ? 'assistente' : 'usuario' })));
        return;
      }
    } catch { /* sem storage */ }
    this.mensagens.set([this.boasVindas()]);
  }

  private apagarConversasSalvas() {
    try {
      Object.keys(sessionStorage)
        .filter((k) => k.startsWith(this.PREFIXO_CONVERSA))
        .forEach((k) => sessionStorage.removeItem(k));
    } catch { /* sem storage */ }
  }

  // ---------------------------------------------------------------- abrir, fechar, esconder
  alternar() {
    this.aberto.update((v) => !v);
    if (this.aberto()) {
      this.rolarParaFim(true);
      // Com "ler em voz alta" ligado, ela dá oi falando
      if (this.falarSempre() && this.mensagens().length <= 1) this.ouvirMensagem(0);
    }
  }

  fechar() { this.aberto.set(false); }

  esconder() {
    this.aberto.set(false);
    this.escondida.set(true);
    try { localStorage.setItem(this.CHAVE_ESCONDIDA, '1'); } catch { /* sem storage */ }
  }

  mostrar() {
    this.escondida.set(false);
    try { localStorage.removeItem(this.CHAVE_ESCONDIDA); } catch { /* sem storage */ }
  }

  // ---------------------------------------------------------------- brincadeira ao tocar na foto
  /** Animação que está rodando agora (cada toque passa para a próxima). */
  brincadeira = signal<'' | 'pulo' | 'giro' | 'coracoes'>('');
  private readonly BRINCADEIRAS = ['pulo', 'giro', 'coracoes'] as const;
  private proximaBrincadeira = 0;
  private fimBrincadeira?: ReturnType<typeof setTimeout>;

  /** Cara da Elô no topo: falando (bico mexendo), ouvindo, pensando ou brincando. */
  readonly expressaoTopo = computed<ExpressaoElo>(() => {
    if (this.voz.estado() === 'falando') return 'falando';
    if (this.voz.ouvindo()) return 'oi';
    if (this.pensando() || this.voz.estado() === 'preparando') return 'pensando';
    switch (this.brincadeira()) {
      case 'pulo': return 'oi';
      case 'giro': return 'piscadinha';
      case 'coracoes': return 'acolhendo';
      default: return 'normal';
    }
  });

  /** Elô grande no começo da conversa. */
  readonly expressaoGrande = computed<ExpressaoElo>(() => {
    if (this.voz.estado() === 'falando') return 'falando';
    return this.mensagens().length <= 1 ? 'oi' : 'normal';
  });

  brincar() {
    clearTimeout(this.fimBrincadeira);
    this.brincadeira.set('');   // reinicia a animação mesmo com toques seguidos
    const atual = this.BRINCADEIRAS[this.proximaBrincadeira];
    this.proximaBrincadeira = (this.proximaBrincadeira + 1) % this.BRINCADEIRAS.length;
    requestAnimationFrame(() => this.brincadeira.set(atual));
    this.fimBrincadeira = setTimeout(() => this.brincadeira.set(''), 1300);
  }

  /** Cara da Elô ao lado de cada resposta. */
  expressaoDa(m: MensagemAssistente, i: number): ExpressaoElo {
    if (this.lendo() === i && this.voz.estado() === 'falando') return 'falando';
    if (m.origem === 'apoio') return 'acolhendo';
    if (this.ehBoasVindas(m)) return 'oi';
    if (m.origem === 'faq') return 'piscadinha';
    return 'normal';
  }

  limparConversa() {
    this.voz.parar();
    this.mensagens.set([this.boasVindas()]);
    this.salvar();
  }

  teclou(ev: KeyboardEvent) {
    // Enter envia; Shift+Enter pula linha
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); this.enviar(); }
    if (ev.key === 'Escape') this.fechar();
  }

  // ---------------------------------------------------------------- perguntar
  async enviar(textoPronto?: string, porVoz = false) {
    const pergunta = (textoPronto ?? this.texto()).trim().slice(0, 600);
    if (!pergunta || this.pensando()) return;
    this.texto.set('');
    this.voz.parar();
    this.adicionar({ autor: 'usuario', texto: pergunta, porVoz });
    const publico = this.publico();

    let resposta: MensagemAssistente;
    if (pareceCrise(pergunta)) {
      // 1. Pedido de socorro: responde na hora, sem IA
      resposta = respostaDeApoio(publico);
    } else if (pedeAlgoRestrito(pergunta) || pareceAtaque(pergunta)) {
      // Área administrativa (secreta) ou tentativa de "quebrar" a Elô: resposta pronta, nada vai para a IA
      resposta = { autor: 'assistente', origem: 'ia', texto: RESPOSTA_RESTRITA };
    } else if (usoDeHoje() >= (this.logado ? LIMITE_DIARIO_LOCAL : LIMITE_VISITANTE_LOCAL)) {
      // Limite do dia: depois dele, só perguntas frequentes
      resposta = responderPeloFaq(pergunta, publico);
    } else {
      // 2. IA (pelo Worker) · 3. se falhar, perguntas frequentes
      this.pensando.set(true);
      try {
        const texto = await perguntarParaIa(this.mensagens(), publico, nomeDaTela(this.rota()));
        contarUso();
        resposta = { autor: 'assistente', origem: 'ia', texto, link: linkCitado(texto, publico) };
      } catch (e) {
        if (!(e instanceof LimiteAtingido) && !(e instanceof AssistenteIndisponivel)) console.warn('Elô:', e);
        resposta = responderPeloFaq(pergunta, publico);
      } finally {
        this.pensando.set(false);
      }
    }

    this.adicionar(resposta);
    if (!porVoz) setTimeout(() => this.campo?.nativeElement.focus(), 50);

    // Pergunta falada, modo conversa ou "ler em voz alta": ela responde falando
    if (porVoz || this.modoConversa() || this.falarSempre()) {
      await this.ouvirMensagem(this.mensagens().length - 1);
    }
  }

  // ---------------------------------------------------------------- voz
  /** Toca/para a leitura de uma resposta. */
  async ouvirMensagem(i: number) {
    if (this.lendo() === i && this.voz.estado() !== 'parada') { this.voz.parar(); return; }
    const m = this.mensagens()[i];
    if (!m) return;
    this.lendo.set(i);
    await this.voz.falar(m.texto);
  }

  alternarFalarSempre() {
    this.falarSempre.update((v) => !v);
    try {
      if (this.falarSempre()) localStorage.setItem(this.CHAVE_FALAR, '1');
      else localStorage.removeItem(this.CHAVE_FALAR);
    } catch { /* sem storage */ }
    if (!this.falarSempre()) this.voz.parar();
    this.mostrarAviso(this.falarSempre() ? 'Vou ler minhas respostas em voz alta 💜' : 'Certo, só vou falar quando você perguntar por voz.');
  }

  /** Toque no microfone: ouve uma pergunta e manda. Tocar de novo para de ouvir. */
  async microfone() {
    if (this.voz.ouvindo()) { this.voz.pararDeOuvir(); return; }
    const falado = await this.ouvirUmaVez();
    if (falado) await this.enviar(falado, true);
  }

  async alternarModoConversa() {
    if (this.modoConversa()) {
      this.modoConversa.set(false);
      this.voz.cancelarOuvir();
      this.voz.parar();
      return;
    }
    this.modoConversa.set(true);
    this.silenciosSeguidos = 0;
    await this.cicloDeConversa();
  }

  /** Ouve → responde falando → ouve de novo, até desligar, fechar ou ficar em silêncio. */
  private async cicloDeConversa() {
    while (this.modoConversa() && this.aberto()) {
      if (this.pensando() || this.voz.estado() !== 'parada') { await esperar(250); continue; }
      const falado = await this.ouvirUmaVez();
      if (!this.modoConversa() || !this.aberto()) break;
      if (!falado) {
        if (++this.silenciosSeguidos >= 2) {
          this.modoConversa.set(false);
          this.mostrarAviso('Desliguei o modo conversa porque ficou silêncio. É só tocar de novo quando quiser 💜');
        }
        continue;
      }
      this.silenciosSeguidos = 0;
      await this.enviar(falado, true);
    }
  }

  private async ouvirUmaVez(): Promise<string | null> {
    try {
      return await this.voz.ouvir();
    } catch (e) {
      this.modoConversa.set(false);
      this.mostrarAviso(e instanceof ErroMicrofone ? e.message : 'Não consegui usar o microfone agora.');
      return null;
    }
  }

  private mostrarAviso(txt: string) {
    clearTimeout(this.fimAviso);
    this.avisoVoz.set(txt);
    this.fimAviso = setTimeout(() => this.avisoVoz.set(''), 5000);
  }

  // ---------------------------------------------------------------- navegação e lista
  irPara(rota: string) {
    this.router.navigate([rota]);
    // no celular a janela cobre a tela: fecha para ver a página
    if (window.innerWidth < 700) this.fechar();
  }

  private adicionar(m: MensagemAssistente) {
    this.mensagens.update((l) => [...l, m].slice(-30));
    this.salvar();
    this.rolarParaFim();
  }

  private salvar() {
    try { sessionStorage.setItem(this.chaveConversa, JSON.stringify(this.mensagens())); } catch { /* sem storage */ }
  }

  private rolarParaFim(focar = false) {
    setTimeout(() => {
      const el = this.lista?.nativeElement;
      // Só com a mensagem de boas-vindas, fica no topo para a Elô aparecer inteira
      if (el) el.scrollTop = this.mensagens().length <= 1 ? 0 : el.scrollHeight;
      if (focar && window.innerWidth >= 700) this.campo?.nativeElement.focus();
    }, 30);
  }
}

function esperar(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
