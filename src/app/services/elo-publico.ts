/**
 * Para quem a Elô está falando: mãe, psicólogo(a), advogado(a), parceiro, adm ou visitante.
 *
 * Primeiro olha a conta (Firestore), que é o que vale. Enquanto isso não chega — ou se a leitura
 * falhar —, adivinha pela tela aberta (ex.: /home-psi → psicólogo). Assim a Elô já abre com as
 * sugestões certas, sem esperar o banco.
 */
import { User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../core/firebase';

export type PublicoElo = 'mae' | 'psicologo' | 'advogado' | 'parceiro' | 'adm' | 'visitante';

/** Telas de cada público (a primeira parte da rota). */
const ROTAS: Record<string, PublicoElo> = {
  admin: 'adm',
  'home-psi': 'psicologo', 'perfil-psi': 'psicologo', 'artigos-favoritos-psi': 'psicologo',
  'home-adv': 'advogado', 'perfil-adv': 'advogado',
  'home-parc': 'parceiro',
  '': 'visitante', profissionais: 'visitante', login: 'visitante', 'login-profissional': 'visitante',
  cadastro: 'visitante', 'cadastro-profissional': 'visitante', 'verificar-email': 'visitante',
};

export function publicoPelaRota(url: string, logado: boolean): PublicoElo {
  const raiz = url.split(/[?#]/)[0].replace(/^\/+/, '').split('/')[0];
  const achado = ROTAS[raiz];
  if (achado === 'visitante') return logado ? 'mae' : 'visitante';
  return achado ?? (logado ? 'mae' : 'visitante');
}

/** Lê a conta no banco. Devolve null se não deu para saber (aí vale a rota). */
export async function publicoDaConta(user: User | null): Promise<PublicoElo | null> {
  if (!user) return 'visitante';
  const uid = user.uid;
  const ler = async (colecao: string) => {
    try { return await getDoc(doc(db, colecao, uid)); } catch { return null; }
  };

  // E-mail técnico do login de profissional: crp_123@elomaterno.profissional
  const email = (user.email || '').toLowerCase();
  if (email.endsWith('@elomaterno.profissional')) {
    if (email.startsWith('crp_')) return 'psicologo';
    if (email.startsWith('oab_')) return 'advogado';
    if (email.startsWith('cnpj_')) return 'parceiro';
  }

  const usuario = await ler('usuarios');
  if (usuario?.exists()) {
    const t = String(usuario.data()['tipo'] || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (t === 'admin' || t === 'adm') return 'adm';
    if (t.includes('psicolog') || t.includes('crp')) return 'psicologo';
    if (t.includes('advogad') || t.includes('oab')) return 'advogado';
    if (t.includes('parc') || t.includes('cnpj')) return 'parceiro';
    if (t.includes('mae') || !t) return 'mae';
  }
  if ((await ler('psicologos'))?.exists()) return 'psicologo';
  if ((await ler('advogados'))?.exists()) return 'advogado';
  if ((await ler('parceiros'))?.exists()) return 'parceiro';
  return null;
}

/** Nome da tela para a Elô saber onde a pessoa está (vai junto da pergunta). */
const NOMES_DAS_TELAS: Record<string, string> = {
  '': 'Página inicial', profissionais: 'Para profissionais', login: 'Entrar (mãe)',
  'login-profissional': 'Entrar (profissional ou parceiro)', cadastro: 'Cadastro de mãe',
  'cadastro-profissional': 'Cadastro de profissional', 'verificar-email': 'Verificar e-mail',
  'home-mae': 'Início', forum: 'Fórum', comentResp: 'Post do fórum', artigos: 'Comunidade',
  'artigo-ind': 'Artigo', artigo_ind: 'Artigo', eventos: 'Eventos', carreiras: 'Carreiras',
  consultoria: 'Consultas', consultas: 'Minhas consultas', 'consultas-lista-psi': 'Marcar consulta',
  'agenda-mae': 'Agenda', chat: 'Mensagens', perfil: 'Meu perfil', questionario: 'Questionário de bem-estar',
  'pos-consulta': 'Depois da consulta', 'artigos-favoritos': 'Artigos salvos',
  'home-psi': 'Painel da psicóloga', 'home-adv': 'Painel da advogada', 'home-parc': 'Portal do parceiro',
  'perfil-profissional': 'Perfil profissional', 'perfil-psi': 'Perfil profissional', 'perfil-adv': 'Perfil profissional',
  admin: 'Painel do administrador', 'termos-de-uso': 'Termos de uso', 'politica-de-privacidade': 'Política de privacidade',
};

export function nomeDaTela(url: string): string {
  const raiz = url.split(/[?#]/)[0].replace(/^\/+/, '').split('/')[0];
  return NOMES_DAS_TELAS[raiz] ?? '';
}
