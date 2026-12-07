/**
 * Importação/exportação de edital via JSON (100% local).
 * Formato "revisoes-concursos/edital" v1 — independente da interface; serve para qualquer concurso.
 */
import { isValidDateStr } from '../utils/date'
import { norm } from '../utils/text'
import { STAGE_TYPES } from './stageEngine'
import { TOPIC_STATUS, CONTEST_STATUS } from './concursoEngine'

export const FORMAT_ID = 'revisoes-concursos/edital'
export const FORMAT_VERSION = 1

const STATUS_ALIAS = {
  nao_iniciado: 'not_started', nao_iniciada: 'not_started', 'não iniciado': 'not_started', em_andamento: 'studying', 'em andamento': 'studying',
  concluido: 'studied', concluído: 'studied', estudado: 'studied', revisado: 'reviewing', revisando: 'reviewing', dominado: 'mastered', parcial: 'partial'
}
export const normalizeStatus = (s) => {
  if (s == null || s === '') return 'not_started'
  const k = String(s).trim()
  if (TOPIC_STATUS[k]) return k
  return STATUS_ALIAS[k.toLowerCase()] || null
}

/** Descobre o tipo da etapa a partir do campo `tipo` ou do nome do evento (regras simples, sem IA). */
const STAGE_RULES = [
  [/isen[cç]/i, 'isencao'], [/pagamento|boleto/i, 'pagamento'], [/inscri[cç]/i, 'inscricoes'], [/gabarito/i, 'gabarito'],
  [/recurso|revis[aã]o|pedido de/i, 'recursos'], [/homologa/i, 'homologacao'], [/convoca/i, 'convocacao'], [/resultado final/i, 'resultado_final'],
  [/resultado preliminar|classifica[cç][aã]o preliminar/i, 'resultado_preliminar'], [/realiza[cç][aã]o da prova objetiva|prova objetiva/i, 'prova_objetiva'],
  [/discursiva/i, 'prova_discursiva'], [/pr[aá]tica/i, 'prova_pratica'], [/t[ií]tulos/i, 'prova_titulos'], [/\btaf\b|aptid[aã]o f[ií]sica/i, 'taf'],
  [/psicol/i, 'psicologica'], [/m[eé]dic/i, 'medica'], [/investiga/i, 'investigacao_social'], [/curso de forma/i, 'curso_formacao'], [/nomea/i, 'nomeacao'], [/posse/i, 'posse'], [/publica[cç]/i, 'publicacao_edital']
]
export function stageKey(tipo, evento) {
  if (tipo && STAGE_TYPES[tipo]) return tipo
  for (const [re, k] of STAGE_RULES) if (re.test(evento || '')) return k
  return 'outro'
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v.trim() : '')
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Hash simples e determinístico (FNV-1a) do conteúdo — evita reimportar o mesmo arquivo em silêncio. */
export function hashJson(obj) {
  const s = JSON.stringify(obj); let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16)
}

/**
 * Valida e normaliza. Retorna { ok, errors:[{path,message}], warnings:[string], data, summary }.
 * `text` é o conteúdo bruto do arquivo.
 */
export function parseEditalJson(text) {
  const errors = [], warnings = []
  const err = (path, message) => errors.push({ path, message })
  let raw
  try { raw = JSON.parse(String(text).replace(/^﻿/, '')) } catch (e) { return { ok: false, errors: [{ path: '(arquivo)', message: `O arquivo não é um JSON válido: ${e.message}` }], warnings } }
  if (!isObj(raw)) return { ok: false, errors: [{ path: '(arquivo)', message: 'O JSON deve ser um objeto com "formato", "concurso" e "disciplinas".' }], warnings }
  if (raw.formato !== FORMAT_ID) err('formato', `Esperado "${FORMAT_ID}". Este arquivo não é um edital compatível.`)
  if (raw.versao !== FORMAT_VERSION) err('versao', `Versão do formato não suportada (esperado ${FORMAT_VERSION}).`)

  const c = raw.concurso
  if (!isObj(c)) err('concurso', 'Campo "concurso" ausente ou inválido.')
  const cargo = isObj(c?.cargo) ? c.cargo : null
  if (isObj(c)) {
    if (!str(c.id)) err('concurso.id', 'Informe um identificador único do concurso (ex.: "ipam-2026-t02").')
    if (!str(c.nome)) err('concurso.nome', 'Informe o nome do concurso.')
    if (!cargo || !str(cargo.nome)) err('concurso.cargo.nome', 'Informe o cargo.')
    if (c.banca != null && typeof c.banca !== 'string') err('concurso.banca', 'A banca deve ser texto.')
    if (c.edital != null && !isObj(c.edital)) err('concurso.edital', 'Deve ser um objeto { numero, publicadoEm }.')
    if (c.edital?.publicadoEm && !isValidDateStr(c.edital.publicadoEm)) err('concurso.edital.publicadoEm', 'Data inválida (use AAAA-MM-DD).')
    if (c.situacao && !CONTEST_STATUS[c.situacao]) err('concurso.situacao', `Situação inválida. Use: ${Object.keys(CONTEST_STATUS).join(', ')}.`)
  }
  const prova = raw.prova == null ? {} : raw.prova
  if (!isObj(prova)) err('prova', 'Campo "prova" inválido.')
  else {
    if (prova.data && !isValidDateStr(prova.data)) err('prova.data', 'Data da prova inválida (use AAAA-MM-DD).')
    for (const k of ['totalQuestoes', 'totalPontos', 'alternativasPorQuestao']) if (prova[k] != null && (num(prova[k]) == null || prova[k] < 0)) err(`prova.${k}`, 'Deve ser um número não negativo.')
  }

  const seen = new Map()
  const unique = (id, path) => { if (!id) { err(`${path}.id`, 'Identificador ausente.'); return } if (seen.has(id)) err(`${path}.id`, `Identificador "${id}" repetido (também em ${seen.get(id)}).`); else seen.set(id, path) }

  const datas = raw.datasImportantes == null ? [] : raw.datasImportantes
  const stages = []
  if (!Array.isArray(datas)) err('datasImportantes', 'Deve ser uma lista.')
  else datas.forEach((d, i) => {
    const p = `datasImportantes[${i}]`
    if (!isObj(d)) return err(p, 'Item inválido.')
    if (!str(d.evento)) err(`${p}.evento`, 'Informe o nome do evento.')
    if (d.inicio != null && d.inicio !== '' && !isValidDateStr(d.inicio)) err(`${p}.inicio`, 'Data inválida (use AAAA-MM-DD).')
    if (d.fim != null && d.fim !== '' && !isValidDateStr(d.fim)) err(`${p}.fim`, 'Data inválida (use AAAA-MM-DD).')
    if (d.inicio && d.fim && d.fim < d.inicio) err(`${p}.fim`, 'O fim não pode ser antes do início.')
    if (d.fim && !d.inicio) err(`${p}.inicio`, 'Informe o início quando há data de fim.')
    if (d.tipo && !STAGE_TYPES[d.tipo]) err(`${p}.tipo`, `Tipo desconhecido. Use um de: ${Object.keys(STAGE_TYPES).join(', ')}.`)
    stages.push({ id: str(d.id), key: stageKey(d.tipo, d.evento), name: str(d.evento), startDate: d.inicio || '', endDate: d.fim || '', time: str(d.horario), description: str(d.observacao) })
  })

  const subjects = []
  const disc = raw.disciplinas
  if (!Array.isArray(disc) || !disc.length) err('disciplinas', 'Informe ao menos uma disciplina.')
  else disc.forEach((d, i) => {
    const p = `disciplinas[${i}]`
    if (!isObj(d)) return err(p, 'Item inválido.')
    unique(str(d.id), p)
    if (!str(d.nome)) err(`${p}.nome`, 'Informe o nome da disciplina.')
    for (const k of ['questoes', 'peso', 'pontuacao']) if (d[k] != null && (num(d[k]) == null || d[k] < 0)) err(`${p}.${k}`, 'Deve ser um número não negativo.')
    if (!Array.isArray(d.conteudos)) { err(`${p}.conteudos`, 'Deve ser uma lista de conteúdos.'); return }
    const items = []
    const readNode = (n, path, depth) => {
      if (!isObj(n)) return err(path, 'Item inválido.')
      unique(str(n.id), path)
      if (!str(n.nome)) err(`${path}.nome`, 'Informe o nome.')
      const st = normalizeStatus(n.status)
      if (st == null) err(`${path}.status`, `Status inválido "${n.status}". Use: ${Object.keys(TOPIC_STATUS).join(', ')}.`)
      if (n.dataConclusao && !isValidDateStr(n.dataConclusao)) err(`${path}.dataConclusao`, 'Data inválida (use AAAA-MM-DD).')
      if (n.dataConclusao && st === 'not_started') warnings.push(`${path}: tem data de conclusão mas status "não iniciado".`)
      if (n.observacoes != null && typeof n.observacoes !== 'string') err(`${path}.observacoes`, 'Deve ser texto.')
      items.push({ extId: str(n.id), depth, text: str(n.nome), status: st || 'not_started', completedAt: n.dataConclusao || '', notes: str(n.observacoes) })
      if (depth === 0 && n.subtopicos != null) {
        if (!Array.isArray(n.subtopicos)) err(`${path}.subtopicos`, 'Deve ser uma lista.')
        else n.subtopicos.forEach((s, j) => readNode(s, `${path}.subtopicos[${j}]`, 1))
      }
    }
    d.conteudos.forEach((n, j) => readNode(n, `${p}.conteudos[${j}]`, 0))
    if (!items.length) warnings.push(`${p}: disciplina sem conteúdos.`)
    subjects.push({ extId: str(d.id), name: str(d.nome), questions: num(d.questoes), weight: num(d.peso), points: num(d.pontuacao), items })
  })

  // coerências (avisos — não bloqueiam)
  for (const s of subjects) if (s.questions != null && s.weight != null && s.points != null && s.questions * s.weight !== s.points) warnings.push(`${s.name}: pontuação (${s.points}) difere de questões × peso (${s.questions * s.weight}).`)
  if (isObj(prova)) {
    const q = subjects.reduce((a, s) => a + (s.questions || 0), 0), pt = subjects.reduce((a, s) => a + (s.points || 0), 0)
    if (prova.totalQuestoes != null && q && q !== prova.totalQuestoes) warnings.push(`Soma das questões das disciplinas (${q}) difere do total informado (${prova.totalQuestoes}).`)
    if (prova.totalPontos != null && pt && pt !== prova.totalPontos) warnings.push(`Soma das pontuações (${pt}) difere do total informado (${prova.totalPontos}).`)
  }
  if (c?.vagas != null && typeof c.vagas !== 'string' && typeof c.vagas !== 'number') err('concurso.vagas', 'Deve ser texto ou número.')
  if (errors.length) return { ok: false, errors, warnings }

  const data = {
    key: str(c.id),
    contest: {
      name: str(c.nome), code: str(c.sigla), editalNumber: str(c.edital?.numero), publishedAt: c.edital?.publicadoEm || '',
      organ: str(c.orgao), city: str(c.municipio), uf: str(c.uf), board: str(c.banca), role: str(cargo.nome), roleCode: str(cargo.codigo), level: str(cargo.nivel),
      vagas: c.vagas == null ? '' : String(c.vagas), requisitos: str(c.requisitos), examDate: prova.data || '', status: c.situacao || 'studying',
      exam: { type: str(prova.tipo), shift: str(prova.turno), totalQuestions: prova.totalQuestoes ?? null, totalPoints: prova.totalPontos ?? null, alternatives: prova.alternativasPorQuestao ?? null, correctPerQuestion: prova.respostasCorretas ?? null },
      extra: isObj(c.informacoesAdicionais) ? c.informacoesAdicionais : {}
    },
    stages, subjects
  }
  const topicCount = subjects.reduce((a, s) => a + s.items.filter((i) => i.depth === 0).length, 0)
  const subCount = subjects.reduce((a, s) => a + s.items.filter((i) => i.depth === 1).length, 0)
  const summary = { disciplines: subjects.length, contents: topicCount, subtopics: subCount, stages: stages.length, hash: hashJson(raw) }
  return { ok: true, errors: [], warnings, data, summary }
}

/** Procura concursos já cadastrados que coincidam com o importado. */
export function findDuplicates(data, contests, hash) {
  const out = []
  for (const c of contests) {
    if (hash && c.importHash === hash) out.push({ contest: c, kind: 'identical', label: 'Este mesmo arquivo já foi importado.' })
    else if (c.importKey && c.importKey === data.key) out.push({ contest: c, kind: 'same_key', label: 'Já existe um concurso importado com o mesmo identificador (conteúdo diferente).' })
    else if (norm(c.name) === norm(data.contest.name) && norm(c.role || '') === norm(data.contest.role) && norm(c.board || '') === norm(data.contest.board)) out.push({ contest: c, kind: 'similar', label: 'Existe um concurso com mesmo nome, cargo e banca.' })
  }
  return out
}

/** Exporta um concurso cadastrado no mesmo formato (round-trip). */
export function buildExportJson({ contest, topics, stages, subjects }) {
  const byId = Object.fromEntries(subjects.map((s) => [s.id, s]))
  const exam = contest.exam || {}
  const struct = Object.fromEntries((contest.examStructure || []).map((e) => [e.subjectId, e]))
  const kids = (id) => topics.filter((t) => t.parentId === id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const node = (t) => ({ id: t.externalId || t.id, nome: t.name, status: t.status, dataConclusao: t.completedAt || null, observacoes: t.notes || '' })
  const disciplinas = (contest.subjectIds || []).filter((id) => byId[id]).map((sid) => {
    const e = struct[sid] || {}
    return {
      id: e.externalId || sid, nome: byId[sid].name, questoes: e.questions ?? null, peso: e.weight ?? null, pontuacao: e.points ?? null,
      conteudos: topics.filter((t) => t.subjectId === sid && !t.parentId).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((t) => ({ ...node(t), subtopicos: kids(t.id).map(node) }))
    }
  })
  return {
    formato: FORMAT_ID, versao: FORMAT_VERSION,
    concurso: {
      id: contest.importKey || contest.id, nome: contest.name, sigla: contest.code || '', edital: { numero: contest.editalNumber || '', publicadoEm: contest.publishedAt || null },
      orgao: contest.organ || '', municipio: contest.city || '', uf: contest.uf || '', banca: contest.board || '', cargo: { nome: contest.role || '', codigo: contest.roleCode || '', nivel: contest.level || '' },
      vagas: contest.vagas || '', requisitos: contest.requisitos || '', situacao: contest.status, informacoesAdicionais: contest.extra || {}
    },
    prova: { tipo: exam.type || '', data: contest.examDate || null, turno: exam.shift || '', totalQuestoes: exam.totalQuestions ?? null, totalPontos: exam.totalPoints ?? null, alternativasPorQuestao: exam.alternatives ?? null, respostasCorretas: exam.correctPerQuestion ?? null },
    datasImportantes: stages.filter((s) => !s.withdrawn).map((s) => ({ id: s.externalId || s.id, evento: s.name, tipo: s.key, inicio: s.startDate || null, fim: s.endDate || null, horario: s.time || '', observacao: s.description || '' })),
    disciplinas
  }
}
