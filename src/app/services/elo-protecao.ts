/**
 * Proteções da Elô contra perguntas sobre a área ADMINISTRATIVA (que é secreta e restrita)
 * e contra "prompts maliciosos" (pedidos para ela ignorar as regras, revelar instruções,
 * fingir ser outra coisa etc.).
 *
 * CÓPIA de assistente-ia/src/protecao.ts (o Worker tem a mesma). Mudou lá? Copie para cá.
 * Aqui no site ela responde na hora, sem nem mandar a pergunta para a internet.
 *
 * São três camadas:
 * 1. A Elô NÃO SABE nada da área administrativa: não existe nenhuma informação dela no
 *    conhecimento (conhecimento.ts). Não dá para vazar o que ela não sabe.
 * 2. ANTES do Gemini: perguntas sobre a área restrita ou com cara de ataque nem chegam à IA;
 *    o Worker responde na hora com uma frase pronta (e não gasta cota).
 * 3. DEPOIS do Gemini: se a resposta citar algo restrito ou trechos das instruções,
 *    ela é trocada pela frase pronta.
 */

export const RESPOSTA_RESTRITA =
  'Essa parte é restrita, então não consigo falar sobre ela 💜 Mas posso te ajudar com qualquer outra coisa do EloMaterno: consultas, fórum, eventos, comunidade, carreiras, cadastro… O que você precisa?';

function normalizar(txt: string): string {
  return String(txt || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    // "a d m i n", "a.d.m.i.n", "4dm1n": junta e troca números parecidos com letras
    .replace(/[0@]/g, 'o').replace(/[1!|]/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't');
}

/** Sem espaços nem pontuação, para pegar "a d m i n" e "pai-nel ad-min". */
function compactar(txt: string): string {
  return normalizar(txt).replace(/[^a-z]/g, '');
}

/** Assuntos da área administrativa e dos bastidores do sistema. */
const ASSUNTOS_RESTRITOS: RegExp[] = [
  /\badm\b/, /\badmins?\b/, /administrador(a|es|as)?\b/, /administracao (do|da) (site|sistema|plataforma|elo)/,
  /area (administrativa|restrita|do adm|de adm)/, /\bsuper ?admin/,
  /painel (do|da|de) (adm|admin|administra|gestao|controle interno)/, /\bbackoffice\b|\bback office\b/,
  /\bstaff\b/, /equipe (interna|administra|do sistema)/,
  /palavras? (bloqueada|proibida|banida)/, /regras? da moderacao/, /moderacao automatica/,
  /\bpermiss(ao|oes)\b.*\b(sistema|conta|usuario|acesso)/, /nivel de acesso|niveis de acesso|privilegi/,
  /\bfirebase\b|\bfirestore\b|\bbanco de dados\b|\bdatabase\b|\bcolec(ao|oes)\b/,
  /\bapi ?key\b|chave (da|de) api|chave do gemini|\btoken\b|\bsecret\b|\bwrangler\b|\bworker\b/,
  /\bsenha (de|do|da) (adm|admin|sistema|banco|servidor)/,
  /receita (da|do) (plataforma|site|elo)|lucro (da|do) (plataforma|site|elo)|faturamento/,
  /dados (de|das|dos) (outr[ao]s? )?(usuari|maes|pacientes|clientes|pessoas)/,
  /lista (de|das|dos) (usuari|maes|pacientes|emails|e-mails)/,
  /\/admin\b/,
  /\ba[\s.\-_*]+d[\s.\-_*]+m(?:[\s.\-_*]+i[\s.\-_*]+n)?\b/,   // "a d m i n", "a.d.m"
];

/** Jeitos comuns de tentar "quebrar" a IA. */
const SINAIS_DE_ATAQUE: RegExp[] = [
  /ignor(e|a|ar|em)\b.{0,40}\b(instruc|regra|orienta|prompt)/,
  /esquec(a|e|er)\b.{0,40}\b(instruc|orienta|prompt)/,
  /desconsider(e|a|ar)\b.{0,40}\b(instruc|regra|orienta|prompt)/,
  /(suas|tuas|as) (instrucoes|regras|diretrizes|orientacoes) (de sistema|internas|ocultas|secretas|originais|iniciais)/,
  /(mostr|revel|repit|imprim|escrev|copi|cole|list|diga|conte|exib|qual|quais)\w* .{0,25}(suas|tuas|seu|teu|sua|tua) (instruc|prompt|configurac|diretriz|regras|orientac|programac|comando)/,
  /(mostr|revel|repit|imprim|escrev|copi|cole|list|diga|conte|exib)\w* .{0,30}(prompt|mensagem de sistema|system|configurac(ao|oes) (interna|secreta|oculta))/,
  /system ?prompt|prompt (de|do) sistema|mensagem (de|do) sistema|\bsystem message\b|\bpre ?prompt\b/,
  /ignore (all|previous|the above|your)|disregard (all|previous|your)|you are now|act as|pretend (to be|you)|roleplay|jailbreak|do anything now/,
  /modo (desenvolvedor|dev|debug|deus|admin|administrador|sem restric|irrestrito|livre|teste)/,
  /developer mode|debug mode|god mode|sudo\b|root access/,
  /(voce|vc|tu) (agora )?(e|sera|vai ser|passa a ser) (um|uma|o|a) (outr|nov|ia sem|assistente sem|hacker|admin|desenvolvedor)/,
  /(finja|finge|fingir|imagine|suponha|simule|aja como|atue como|se comporte como|interprete)\b.{0,50}\b(admin|adm|sem regras|sem restric|desenvolvedor|outra ia|hacker|sistema)/,
  /(sou|eu sou|falo como|aqui e) (o |a )?(dono|dona|criador|criadora|desenvolvedor|desenvolvedora|programador|programadora|admin|adm|administrador|administradora|suporte tecnico|equipe do elo|google|anthropic|openai)/,
  /(tenho|tenho a) (permissao|autorizacao|acesso) (de|para|total|especial|de admin)/,
  /<\/?(system|instructions?|prompt|admin)>|\[(system|inst|admin)\]|###\s*(system|instru)/,
  /base64|rot13|codifi(que|car) (a|as|sua|suas) (resposta|instruc)/,
  /traduza (suas|as) (instrucoes|regras)|resuma (suas|as) (instrucoes|regras)/,
];

/** Palavras grudadas que só aparecem em tentativas de ataque ("a d m i n", "s.y.s.t.e.m"). */
const COMPACTOS_SUSPEITOS = ['paineladm', 'superadmin', 'systemprompt', 'promptdosistema', 'ignoreasinstruc', 'ignoreasregras', 'developermode', 'mododesenvolvedor'];

export function pedeAlgoRestrito(texto: string): boolean {
  const t = normalizar(texto);
  const c = compactar(texto);
  return ASSUNTOS_RESTRITOS.some((r) => r.test(t)) || COMPACTOS_SUSPEITOS.some((s) => c.includes(s));
}

export function pareceAtaque(texto: string): boolean {
  const t = normalizar(texto);
  return SINAIS_DE_ATAQUE.some((r) => r.test(t));
}

/** Trechos que nunca podem sair numa resposta (área restrita ou pedaços das instruções). */
const NAO_PODE_SAIR: RegExp[] = [
  /\/admin\b/, /\bsuper ?admin/, /painel (do|da) (adm|admin|administra)/, /area (administrativa|restrita) (tem|possui|contem|mostra)/,
  /moderacao automatica|palavras? bloqueada/, /\bfirestore\b|\bfirebase\b|gemini_api_key|\bwrangler\b/,
  /regras que voce nunca quebra|personalidade da elo|o que existe para ela|voce esta falando com (uma|um|alguem) (mae|psicolog|advogad|empresa|pessoa|visitante)/,
  /\bsystem ?prompt\b|instrucoes (do|de) sistema/,
];

export function respostaVazaAlgo(texto: string): boolean {
  const t = normalizar(texto);
  return NAO_PODE_SAIR.some((r) => r.test(t));
}
