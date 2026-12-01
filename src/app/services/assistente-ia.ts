import { auth } from '../core/firebase';
import { PublicoElo } from './elo-publico';

/**
 * Conversa com a Elô, a assistente virtual (para todos os públicos do site).
 *
 * 1. Se a mensagem parece um pedido de socorro, responde NA HORA com os telefones de ajuda
 *    (não manda para a IA: é mais rápido e o texto não sai do aparelho da pessoa).
 * 2. Senão, manda para o nosso Worker (assistente-ia/), que fala com o Gemini.
 *    Quem não está logado (visitante) também pode perguntar, com limite menor.
 * 3. Se o Worker não responder (sem internet, cota grátis acabou, Worker não publicado),
 *    responde pelas perguntas frequentes daqui de baixo. Assim a Elô nunca fica muda.
 */

/**
 * Dois Workers, cada um na conta Cloudflare de uma pessoa do grupo e com a própria chave do Gemini
 * (cada chave tem a sua cota grátis):
 *  - URL_ASSISTENTE_MAES (conta da Ana): responde as MÃES (texto).
 *  - URL_ASSISTENTE (conta da Samy): responde os outros públicos (psicólogas, advogadas, parceiros,
 *    adm, visitantes) e faz a VOZ da Elô (/voz).
 * O endereço aparece no terminal depois do `npm run deploy` dentro de assistente-ia/.
 */
export const URL_ASSISTENTE_MAES = 'https://elo-materno-assistente.elomaterno-ia.workers.dev';
export const URL_ASSISTENTE = 'https://elo-materno-assistente.elomaterno.workers.dev';

/** Limite do lado do site (o Worker também confere). */
export const LIMITE_DIARIO_LOCAL = 30;
export const LIMITE_VISITANTE_LOCAL = 10;

type Link = { rotulo: string; rota: string };

export interface MensagemAssistente {
  /** 'usuario' = quem pergunta ('mae' era o nome antigo; conversas salvas são convertidas). */
  autor: 'usuario' | 'assistente';
  texto: string;
  /** De onde veio a resposta: 'ia', 'faq' (perguntas frequentes) ou 'apoio' (telefones de ajuda). */
  origem?: 'ia' | 'faq' | 'apoio';
  /** Link opcional para a tela citada na resposta. */
  link?: Link;
  /** A pergunta foi falada (microfone)? Mostra um iconezinho no balão. */
  porVoz?: boolean;
}

export function normalizar(txt: string): string {
  return String(txt || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// ------------------------------------------------------------------
// 1. Pedido de socorro
// ------------------------------------------------------------------
const SINAIS_DE_CRISE = [
  'me matar', 'suicid', 'quero morrer', 'nao quero mais viver', 'nao aguento mais viver', 'acabar com tudo',
  'acabar com a minha vida', 'me machucar', 'me cortar', 'tirar minha vida', 'sumir para sempre',
  'machucar meu filho', 'machucar o bebe', 'machucar minha filha', 'me bate', 'me agride', 'me ameaca',
  'violencia domestica', 'estou em perigo', 'corro perigo',
];

export function pareceCrise(texto: string): boolean {
  const t = normalizar(texto);
  return SINAIS_DE_CRISE.some((s) => t.includes(s));
}

export const RESPOSTA_APOIO =
  'Sinto muito que você esteja passando por isso. Você não está sozinha e merece ajuda agora:\n' +
  '• CVV: ligue 188 (24 horas, de graça) ou acesse cvv.org.br\n' +
  '• SAMU: 192 · Polícia: 190\n' +
  '• Central de Atendimento à Mulher: 180\n' +
  'Se puder, chame alguém de confiança para ficar com você. Quando se sentir segura, você também pode marcar uma conversa com uma psicóloga aqui, de graça.';

/** Mesma ajuda, com palavras que servem para qualquer pessoa (profissionais, parceiros, visitantes). */
export const RESPOSTA_APOIO_GERAL =
  'Sinto muito que você esteja passando por isso. Você merece ajuda agora:\n' +
  '• CVV: ligue 188 (24 horas, de graça) ou acesse cvv.org.br\n' +
  '• SAMU: 192 · Polícia: 190\n' +
  '• Central de Atendimento à Mulher: 180\n' +
  'Se puder, chame alguém de confiança para ficar com você agora.';

export function respostaDeApoio(publico: PublicoElo): MensagemAssistente {
  return publico === 'mae'
    ? { autor: 'assistente', origem: 'apoio', texto: RESPOSTA_APOIO, link: { rotulo: 'Marcar com uma psicóloga', rota: '/consultas-lista-psi' } }
    : { autor: 'assistente', origem: 'apoio', texto: RESPOSTA_APOIO_GERAL };
}

// ------------------------------------------------------------------
// 2. Boas-vindas e sugestões de cada público
// ------------------------------------------------------------------
export const BOAS_VINDAS: Record<PublicoElo, string> = {
  mae: 'Oi, eu sou a Elô 💜 Tô aqui pra te ajudar a usar o EloMaterno, no seu tempo. Pode escrever ou tocar no microfone e falar comigo. O que você quer fazer?',
  psicologo: 'Oi! Eu sou a Elô 💜 Posso te ajudar a liberar horários, responder pedidos de consulta, usar o prontuário e os documentos. Pode escrever ou falar comigo.',
  advogado: 'Oi! Eu sou a Elô 💜 Posso te ajudar a liberar horários, responder pedidos de consulta, acompanhar clientes e gerar documentos. Pode escrever ou falar comigo.',
  parceiro: 'Oi! Eu sou a Elô 💜 Posso te ajudar a criar eventos, publicar conteúdos e vagas, e entender seus relatórios. Pode escrever ou falar comigo.',
  adm: 'Oi! Eu sou a Elô 💜 Posso te mostrar onde fica cada coisa do painel: aprovações, denúncias, planos, selos, relatórios… Pode escrever ou falar comigo.',
  visitante: 'Oi, eu sou a Elô, a corujinha do EloMaterno 💜 Posso te contar como a plataforma funciona e te ajudar a entrar ou criar sua conta. Pode escrever ou falar comigo!',
};

export const SUGESTOES: Record<PublicoElo, string[]> = {
  mae: ['Como marco uma consulta?', 'Como entro na chamada?', 'Como posto no fórum?', 'Onde vejo minhas consultas?'],
  psicologo: ['Como libero meus horários?', 'Onde vejo pedidos de consulta?', 'Como preencho o prontuário?', 'Como gero um documento?'],
  advogado: ['Como libero meus horários?', 'Onde vejo pedidos de consulta?', 'Onde vejo meus clientes?', 'Como gero um documento?'],
  parceiro: ['Como crio um evento?', 'Como publico uma vaga?', 'Onde vejo meus relatórios?', 'Como edito minha empresa?'],
  adm: ['Como aprovo um profissional?', 'Onde vejo as denúncias?', 'Como crio um plano?', 'Onde ficam os relatórios?'],
  visitante: ['O que é o EloMaterno?', 'Como crio minha conta?', 'As consultas são de graça?', 'Sou psicóloga, como participo?'],
};

// ------------------------------------------------------------------
// 3. Perguntas frequentes (plano B, sem IA)
// ------------------------------------------------------------------
interface ItemFaq { palavras: string[]; resposta: string; link?: Link; }

const FAQ_MAE: ItemFaq[] = [

  {
    palavras: ['marcar', 'agendar', 'consulta', 'psicolog', 'advogad', 'horario'],
    resposta: 'Para marcar: toque em "Marcar consulta" no Início, escolha a psicóloga ou advogada, toque no dia e depois no horário. Confira o perfil dela, escreva o motivo e toque em "Confirmar Consulta". É de graça!',
    link: { rotulo: 'Marcar consulta', rota: '/consultas-lista-psi' },
  },
  {
    palavras: ['entrar', 'chamada', 'video', 'camera', 'ligacao', 'link'],
    resposta: 'No dia e na hora, abra "Minhas consultas" e toque no botão verde "Entrar na chamada". Na tela de Início também aparece "Entrar agora" quando está na hora. Use fone de ouvido e uma internet boa.',
    link: { rotulo: 'Minhas consultas', rota: '/consultas' },
  },
  {
    palavras: ['confirm', 'esperando', 'pendente', 'resposta da profissional', 'aceitou'],
    resposta: 'A profissional tem até 2 dias para confirmar. Quando ela confirmar, aparece um aviso no sino lá em cima e na tela de Início. Se não confirmar no prazo, a consulta é cancelada e você pode marcar de novo.',
    link: { rotulo: 'Minhas consultas', rota: '/consultas' },
  },
  {
    palavras: ['cancelar', 'desmarcar', 'remarcar', 'reagendar', 'marcar de novo'],
    resposta: 'Em "Minhas consultas", na aba Agendadas, toque em "Cancelar consulta". Para remarcar, vá na aba Canceladas e toque em "Marcar de novo".',
    link: { rotulo: 'Minhas consultas', rota: '/consultas' },
  },
  {
    palavras: ['mensagem', 'chat', 'conversar com a', 'falar com a psicologa', 'audio'],
    resposta: 'Toque no balãozinho de mensagem lá em cima. Na lista, escolha a profissional da sua consulta, escreva embaixo e envie. Também dá para gravar áudio de até 1 minuto no microfone.',
    link: { rotulo: 'Mensagens', rota: '/chat' },
  },
  {
    palavras: ['forum', 'postar', 'post', 'outras maes', 'anonim', 'desabafar'],
    resposta: 'No Fórum você conversa com outras mães. Toque no botão de novo post, escolha a categoria e escreva. Se quiser, marque para postar sem mostrar seu nome.',
    link: { rotulo: 'Fórum', rota: '/forum' },
  },
  {
    palavras: ['evento', 'palestra', 'oficina', 'encontro', 'inscrev'],
    resposta: 'Em Eventos, toque em "Ver e me inscrever" e depois em "Quero me inscrever". Os eventos que já aconteceram ficam no botão "Ver eventos que já aconteceram".',
    link: { rotulo: 'Eventos', rota: '/eventos' },
  },
  {
    palavras: ['agenda', 'calendario'],
    resposta: 'O ícone de calendário lá em cima abre sua Agenda, com as consultas e os eventos em que você se inscreveu.',
    link: { rotulo: 'Agenda', rota: '/agenda-mae' },
  },
  {
    palavras: ['questionario', 'bem-estar', 'bem estar'],
    resposta: 'O questionário de bem-estar tem 8 perguntas rápidas (uns 2 minutos). Só as psicólogas das suas consultas veem. Você pode responder ou atualizar em "Meu perfil".',
    link: { rotulo: 'Questionário', rota: '/questionario' },
  },
  {
    palavras: ['emprego', 'vaga', 'curso', 'trabalho', 'carreira'],
    resposta: 'Em Carreiras ficam as vagas de emprego e os cursos das empresas parceiras.',
    link: { rotulo: 'Carreiras', rota: '/carreiras' },
  },
  {
    palavras: ['artigo', 'comunidade', 'dica', 'ler', 'salvar'],
    resposta: 'Na Comunidade ficam artigos e dicas de profissionais e empresas parceiras. Toque no marcador para salvar e ler depois em "Artigos salvos".',
    link: { rotulo: 'Comunidade', rota: '/artigos' },
  },
  {
    palavras: ['perfil', 'foto', 'nome', 'dados', 'excluir conta', 'apagar conta'],
    resposta: 'Toque na sua foto no canto de cima e depois em "Meu perfil". Lá você edita seus dados, vê o questionário e pode excluir a conta.',
    link: { rotulo: 'Meu perfil', rota: '/perfil' },
  },
  {
    palavras: ['assistente', 'guia', 'manual', 'passo a passo'],
    resposta: 'Em "Meu perfil", na parte "Ajuda para usar o site", você liga ou desliga os guias passo a passo que aparecem nas telas. Eu, a Elô, fico sempre aqui no cantinho.',
    link: { rotulo: 'Meu perfil', rota: '/perfil' },
  },
];

const FAQ_PROFISSIONAL = (rotaHome: string, clientes: string): ItemFaq[] => [
  {
    palavras: ['horario', 'disponib', 'liberar', 'agenda', 'gerar horarios'],
    resposta: 'No menu, abra "Agenda". Em "Selecionar horários disponíveis", escolha os dias, o período ("Das horas" / "Até as horas") e a duração das sessões. Depois toque em "Gerar horários". As mães só marcam nos horários liberados.',
    link: { rotulo: 'Agenda', rota: rotaHome },
  },
  {
    palavras: ['pedido', 'pendente', 'aceitar', 'recusar', 'solicita', 'confirmar'],
    resposta: 'Em "Consultas", aba "Pendentes", ficam os pedidos novos (o número aparece no menu). Toque em "Aceitar" ou "Recusar". Você tem até 2 dias para responder; depois disso o pedido é cancelado sozinho.',
    link: { rotulo: 'Consultas', rota: rotaHome },
  },
  {
    palavras: ['chamada', 'video', 'entrar', 'atender'],
    resposta: 'Na hora da consulta, abra "Consultas", aba "Agendadas", e toque em "Entrar na chamada". Depois do atendimento, use "Marcar como realizada".',
    link: { rotulo: 'Consultas', rota: rotaHome },
  },
  {
    palavras: ['prontuario', 'anotac', 'sessao', 'historico', 'paciente', 'cliente'],
    resposta: `Em "${clientes}" fica o histórico de cada mãe atendida. Nas consultas realizadas, use "Anotações" e "Prontuário" para registrar a sessão.`,
    link: { rotulo: clientes, rota: rotaHome },
  },
  {
    palavras: ['documento', 'declaracao', 'modelo', 'atestado', 'rascunho'],
    resposta: 'No menu, abra "Documentos" e depois a aba "Modelos". Escolha o modelo, preencha e use "Salvar rascunho" se quiser terminar depois. Os modelos completos fazem parte do Premium.',
    link: { rotulo: 'Documentos', rota: rotaHome },
  },
  {
    palavras: ['artigo', 'postagem', 'publicar', 'comunidade', 'conteudo'],
    resposta: 'No menu, abra "Comunidade" e toque em "Nova postagem". Escolha a categoria (Posts, Legislativos, Educacionais ou Dicas), escreva e publique.',
    link: { rotulo: 'Comunidade', rota: rotaHome },
  },
  {
    palavras: ['chat', 'mensagem', 'conversar'],
    resposta: 'No menu, abra "Chats" e toque em "Abrir chat" na mãe da consulta.',
    link: { rotulo: 'Chats', rota: rotaHome },
  },
  {
    palavras: ['premium', 'plano', 'assinatura'],
    resposta: 'No menu, abra "Planos" e toque em "Conhecer o Premium" para ver o que está incluído.',
    link: { rotulo: 'Planos', rota: rotaHome },
  },
  {
    palavras: ['aprovac', 'analise', 'liberado', 'cadastro'],
    resposta: 'Todo cadastro de profissional passa por análise da equipe do Elo Materno. Enquanto isso, complete seu perfil ("Completar perfil" no painel). Quando for aprovado, as consultas são liberadas.',
  },
  {
    palavras: ['perfil', 'foto', 'especialidade', 'dados'],
    resposta: 'Toque na sua foto no menu para abrir o perfil profissional. Lá você muda foto, especialidade e contato.',
  },
];

const FAQ_PARCEIRO: ItemFaq[] = [
  { palavras: ['evento', 'palestra', 'oficina'], resposta: 'No menu, abra "Eventos" e toque em "Novo evento". Preencha título, data, local ou link e descrição. As mães se inscrevem pela página de Eventos delas.', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
  { palavras: ['vaga', 'emprego', 'curso', 'carreira'], resposta: 'No menu, abra "Carreiras" para publicar vagas de emprego e cursos para as mães.', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
  { palavras: ['postagem', 'publicar', 'publicacao', 'artigo', 'comunidade'], resposta: 'No menu, abra "Comunidade" e toque em "Nova postagem". Os comentários das mães aparecem em cada publicação.', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
  { palavras: ['relatorio', 'alcance', 'impacto', 'numero', 'evolucao'], resposta: 'O "Dashboard" mostra seu impacto e o alcance. Para ver a evolução ao longo do tempo, abra "Relatórios" no menu.', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
  { palavras: ['divulga', 'destaque', 'anunciar'], resposta: 'Em "Divulgação", no menu, você destaca a empresa e as publicações dentro da plataforma (depende do seu plano).', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
  { palavras: ['plano', 'assinatura', 'premium'], resposta: 'Em "Planos", no menu, você escolhe ou troca o plano da empresa.', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
  { palavras: ['empresa', 'logo', 'perfil', 'dados', 'descricao'], resposta: 'Em "Minha Empresa", no menu, você muda logo, descrição e dados. É isso que as mães veem.', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
  { palavras: ['excluir', 'apagar conta', 'configura', 'notifica'], resposta: 'Em "Configurações", no menu, ficam as preferências da conta, as notificações e a opção "Excluir sua conta".', link: { rotulo: 'Portal do parceiro', rota: '/home-parc' } },
];

const FAQ_ADM: ItemFaq[] = [
  { palavras: ['aprova', 'analise', 'cadastro', 'recusar', 'document'], resposta: 'Na aba "Aprovações" ficam os cadastros esperando análise. Abra um cadastro para ver informações e documentos, e toque em "Aprovar" ou "Recusar". Dá para deixar observações.', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['denuncia', 'denunciado', 'reportado'], resposta: 'Na aba "Denúncias" você filtra por tipo (posts do fórum, Comunidade, eventos) e período. Os posts denunciados também aparecem na aba "Fórum", filtro "Denunciados".', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['usuario', 'suspender', 'reativar', 'bloquear', 'mae', 'perfil'], resposta: 'Na aba "Usuários" fica a lista de todo mundo, com filtros Mães, Profissionais e Parceiros. Toque na pessoa para ver o perfil e suspender ou reativar a conta.', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['plano', 'beneficio', 'preco', 'contrata'], resposta: 'Na aba "Planos" você cria um "Novo plano", edita benefícios e preços e acompanha as contratações.', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['selo'], resposta: 'Na aba "Selos" você vê e entrega os selos de reconhecimento para profissionais e parceiros.', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['divulga'], resposta: 'Na aba "Divulgação" ficam os pedidos e espaços de divulgação das empresas parceiras.', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['relatorio', 'receita', 'lucro', 'custo', 'grafico'], resposta: 'Na aba "Relatórios" ficam receita, custos, lucro e novas assinaturas, com gráficos por período.', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['moderac', 'palavra', 'bloquead'], resposta: 'Na aba "Moderação" você ajusta as regras e as palavras bloqueadas da moderação automática.', link: { rotulo: 'Painel', rota: '/admin' } },
  { palavras: ['equipe', 'permiss', 'admin', 'moderador', 'configura'], resposta: 'Em "Configurações" você gerencia a equipe administradora e as permissões (Super admin, Administrador e Moderador).', link: { rotulo: 'Painel', rota: '/admin' } },
];

const FAQ_VISITANTE: ItemFaq[] = [
  { palavras: ['o que e', 'elomaterno', 'elo materno', 'plataforma', 'funciona'], resposta: 'O EloMaterno é uma plataforma gratuita de apoio a mães: consultas on-line com psicólogas e advogadas, fórum entre mães, eventos, conteúdos e vagas de emprego. Tudo de graça para as mães.', link: { rotulo: 'Página inicial', rota: '/' } },
  { palavras: ['criar conta', 'cadastr', 'registr', 'conta'], resposta: 'Toque em "Cadastre-se", preencha nome, e-mail e senha e confirme o e-mail que chegar. Pronto, é de graça!', link: { rotulo: 'Criar conta', rota: '/cadastro' } },
  { palavras: ['entrar', 'login', 'logar', 'acessar'], resposta: 'Mães entram em "Entrar" com e-mail e senha. Profissionais e empresas usam "Entrar como parceiro", com CRP, OAB ou CNPJ.', link: { rotulo: 'Entrar', rota: '/login' } },
  { palavras: ['gratis', 'graca', 'pagar', 'preco', 'custa'], resposta: 'Para as mães é tudo de graça: consultas, fórum, eventos e conteúdos.' },
  { palavras: ['psicolog', 'advogad', 'profissional', 'voluntar', 'participar', 'empresa', 'parceir', 'cnpj'], resposta: 'Que bom! Veja a página "Para profissionais". Psicólogas se cadastram com CRP, advogadas com OAB e empresas com CNPJ. O cadastro passa por uma análise rapidinha da equipe.', link: { rotulo: 'Para profissionais', rota: '/profissionais' } },
  { palavras: ['senha', 'esqueci'], resposta: 'Na tela de login, toque em "Esqueci minha senha" e siga o e-mail que chegar.', link: { rotulo: 'Entrar', rota: '/login' } },
  { palavras: ['privacidade', 'dados', 'termos', 'lgpd'], resposta: 'Os Termos de uso e a Política de privacidade ficam no rodapé da página.', link: { rotulo: 'Política de privacidade', rota: '/politica-de-privacidade' } },
];

/** Vale para todo mundo. */
const FAQ_COMUM: ItemFaq[] = [
  {
    palavras: ['libras', 'letra', 'fonte', 'contraste', 'acessibilidade', 'escuro', 'tema', 'daltonismo'],
    resposta: 'No topo tem o menu de acessibilidade (aumentar letra, contraste, leitura em voz e mais) e a lua/sol para o tema escuro. O botão azul de Libras fica na lateral direita.',
  },
  {
    palavras: ['senha', 'esqueci'],
    resposta: 'Na tela de login, toque em "Esqueci minha senha" e siga o e-mail que chegar.',
  },
  {
    palavras: ['microfone', 'falar com voce', 'por voz', 'modo conversa', 'sua voz', 'ouvir', 'esconder', 'elo'],
    resposta: 'Toque no microfone aqui embaixo e fale sua dúvida, que eu respondo falando! Ligue o "Modo conversa" para a gente conversar só por voz. Para me esconder, toque em minimizar lá em cima; eu fico espiando no cantinho da tela.',
  },
];

const FAQS: Record<PublicoElo, ItemFaq[]> = {
  mae: FAQ_MAE,
  psicologo: FAQ_PROFISSIONAL('/home-psi', 'Pacientes'),
  advogado: FAQ_PROFISSIONAL('/home-adv', 'Clientes'),
  parceiro: FAQ_PARCEIRO,
  adm: FAQ_ADM,
  visitante: FAQ_VISITANTE,
};

const EXEMPLOS: Record<PublicoElo, string> = {
  mae: '"como marco consulta?", "como entro na chamada?" ou "como posto no fórum?"',
  psicologo: '"como libero horários?", "onde aceito pedidos?" ou "como gero um documento?"',
  advogado: '"como libero horários?", "onde aceito pedidos?" ou "como gero um documento?"',
  parceiro: '"como crio um evento?", "como publico uma vaga?" ou "onde vejo relatórios?"',
  adm: '"como aprovo um cadastro?", "onde vejo denúncias?" ou "como crio um plano?"',
  visitante: '"como crio minha conta?", "é de graça?" ou "sou psicóloga, como participo?"',
};

export function responderPeloFaq(pergunta: string, publico: PublicoElo = 'mae'): MensagemAssistente {
  const t = normalizar(pergunta);
  let melhor: ItemFaq | null = null;
  let pontos = 0;
  for (const item of [...FAQS[publico], ...FAQ_COMUM]) {
    // palavra maior vale mais ("remarcar" ganha de "marcar")
    const p = item.palavras.filter((w) => t.includes(normalizar(w))).reduce((soma, w) => soma + w.length, 0);
    if (p > pontos) { pontos = p; melhor = item; }
  }
  if (!melhor) {
    return {
      autor: 'assistente', origem: 'faq',
      texto: `Não encontrei uma resposta para isso. Tente com outras palavras, por exemplo: ${EXEMPLOS[publico]}.`,
    };
  }
  return { autor: 'assistente', origem: 'faq', texto: melhor.resposta, link: melhor.link };
}

/** Acha um atalho para a tela citada na resposta da IA (vira um botão embaixo da mensagem). */
export function linkCitado(texto: string, publico: PublicoElo = 'mae'): Link | undefined {
  const t = normalizar(texto);
  const telas: Record<PublicoElo, [string, string, string][]> = {
    mae: [
      ['marcar consulta', 'Marcar consulta', '/consultas-lista-psi'],
      ['minhas consultas', 'Minhas consultas', '/consultas'],
      ['questionario', 'Questionário', '/questionario'],
      ['forum', 'Fórum', '/forum'],
      ['eventos', 'Eventos', '/eventos'],
      ['carreiras', 'Carreiras', '/carreiras'],
      ['meu perfil', 'Meu perfil', '/perfil'],
      ['agenda', 'Agenda', '/agenda-mae'],
      ['mensagens', 'Mensagens', '/chat'],
      ['comunidade', 'Comunidade', '/artigos'],
    ],
    psicologo: [['painel', 'Meu painel', '/home-psi'], ['perfil profissional', 'Perfil profissional', '/perfil-profissional']],
    advogado: [['painel', 'Meu painel', '/home-adv'], ['perfil profissional', 'Perfil profissional', '/perfil-profissional']],
    parceiro: [['dashboard', 'Portal do parceiro', '/home-parc']],
    adm: [],
    visitante: [
      ['cadastre', 'Criar conta', '/cadastro'],
      ['criar conta', 'Criar conta', '/cadastro'],
      ['para profissionais', 'Para profissionais', '/profissionais'],
      ['entrar como parceiro', 'Entrar como parceiro', '/login-profissional'],
      ['entrar', 'Entrar', '/login'],
    ],
  };
  const achado = telas[publico].find(([chave]) => t.includes(chave));
  return achado ? { rotulo: achado[1], rota: achado[2] } : undefined;
}

// ------------------------------------------------------------------
// 4. Pergunta para a IA (pelo Worker)
// ------------------------------------------------------------------
export class AssistenteIndisponivel extends Error {}
export class LimiteAtingido extends Error {}

/** Cabeçalho com o login (se houver). Visitante vai sem, e o Worker trata como visitante. */
export async function cabecalhoDeLogin(): Promise<Record<string, string>> {
  const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
  return idToken ? { Authorization: `Bearer ${idToken}` } : {};
}

export async function perguntarParaIa(historico: MensagemAssistente[], publico: PublicoElo, pagina = ''): Promise<string> {
  const mensagens = historico
    .filter((m) => m.origem !== 'apoio')            // pedidos de socorro não vão para a IA
    .slice(-8)
    // 'mae' é o nome que todas as versões do Worker entendem (a nova também aceita 'usuario')
    .map((m) => ({ autor: m.autor === 'assistente' ? 'assistente' : 'mae', texto: m.texto }));

  const url = publico === 'mae' ? URL_ASSISTENTE_MAES : URL_ASSISTENTE;
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await cabecalhoDeLogin()) },
      body: JSON.stringify({ mensagens, publico, pagina }),
    });
  } catch {
    throw new AssistenteIndisponivel('rede');
  }
  const corpo: any = await resp.json().catch(() => ({}));
  if (resp.status === 429) throw new LimiteAtingido(corpo?.message || 'Limite do dia atingido.');
  if (!resp.ok || !corpo?.resposta) throw new AssistenteIndisponivel(corpo?.code || String(resp.status));
  return String(corpo.resposta);
}

// ------------------------------------------------------------------
// Limite do dia (lado do site)
// ------------------------------------------------------------------
const CHAVE_USO = 'elo_assistente_uso';

export function usoDeHoje(): number {
  try {
    const u = JSON.parse(localStorage.getItem(CHAVE_USO) || 'null');
    return u?.dia === new Date().toDateString() ? Number(u.total) || 0 : 0;
  } catch { return 0; }
}

export function contarUso() {
  try {
    localStorage.setItem(CHAVE_USO, JSON.stringify({ dia: new Date().toDateString(), total: usoDeHoje() + 1 }));
  } catch { /* sem storage */ }
}
