import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { setActivePinia, createPinia } from 'pinia'
import { deleteDatabase } from '../src/database/db'
import { getAll } from '../src/database/repository'
import { parseEditalJson, findDuplicates } from '../src/services/jsonEdital'
import { useSubjectsStore } from '../src/stores/subjects'
import { useSettingsStore } from '../src/stores/settings'
import { useStudiesStore } from '../src/stores/studies'
import { useConcursoStore } from '../src/stores/concurso'
import { useEditalStore } from '../src/stores/edital'
import { buildBackup, restoreBackup } from '../src/services/backupService'
import { todayStr } from '../src/utils/date'

globalThis.matchMedia = () => ({ matches: false, addEventListener() {} })
globalThis.document = { documentElement: { setAttribute() {} }, querySelector: () => null }

const FILE = readFileSync('public/exemplos/ipam-tecnico-informatica.json', 'utf8')
const raw = () => JSON.parse(FILE)
async function boot() {
  await deleteDatabase(); setActivePinia(createPinia())
  await useSettingsStore().load(); await useSubjectsStore().load(); await useConcursoStore().load()
  const e = useEditalStore(); await e.load(); return e
}

describe('validação do JSON', () => {
  it('aceita o JSON do IPAM sem erros nem avisos e conta tudo', () => {
    const r = parseEditalJson(FILE)
    expect(r.ok).toBe(true); expect(r.warnings).toEqual([])
    expect(r.summary).toMatchObject({ disciplines: 6, contents: 78, subtopics: 305, stages: 25 })
    expect(r.data.contest).toMatchObject({ board: 'IBADE', roleCode: 'T02', examDate: '2027-02-21', editalNumber: '001/2026', publishedAt: '2026-10-28' })
    expect(r.data.subjects.map((s) => [s.questions, s.weight, s.points])).toEqual([[10, 1, 10], [5, 1, 5], [5, 1, 5], [5, 1, 5], [5, 1, 5], [50, 2, 100]])
  })
  it('rejeita JSON inválido, objeto errado e formato incompatível com mensagens claras', () => {
    expect(parseEditalJson('{ quebrado').errors[0].message).toMatch(/não é um JSON válido/)
    expect(parseEditalJson('[]').ok).toBe(false)
    expect(parseEditalJson(JSON.stringify({ formato: 'outro' })).errors.some((e) => e.path === 'formato')).toBe(true)
  })
  it('aponta campos ausentes, tipos errados, datas inválidas e ids repetidos', () => {
    const j = raw(); delete j.concurso.nome; j.prova.data = '2027-13-40'; j.disciplinas[0].questoes = 'dez'
    j.disciplinas[1].id = j.disciplinas[0].id; j.disciplinas[0].conteudos[0].status = 'xyz'; j.datasImportantes[0].fim = '2020-01-01'
    const paths = parseEditalJson(JSON.stringify(j)).errors.map((e) => e.path)
    for (const p of ['concurso.nome', 'prova.data', 'disciplinas[0].questoes', 'disciplinas[1].id', 'disciplinas[0].conteudos[0].status', 'datasImportantes[0].fim']) expect(paths).toContain(p)
  })
  it('avisa (sem bloquear) quando totais não batem', () => {
    const j = raw(); j.prova.totalQuestoes = 81
    const r = parseEditalJson(JSON.stringify(j)); expect(r.ok).toBe(true); expect(r.warnings.join(' ')).toMatch(/81/)
  })
  it('não limita a 6 disciplinas e aceita nomes de status em português', () => {
    const j = raw(); j.disciplinas.push({ id: 'x', nome: 'Extra', conteudos: [{ id: 'x1', nome: 'C', status: 'concluido', dataConclusao: '2026-11-01', subtopicos: [] }] })
    const r = parseEditalJson(JSON.stringify(j)); expect(r.ok).toBe(true); expect(r.summary.disciplines).toBe(7)
    expect(r.data.subjects[6].items[0].status).toBe('studied')
  })
})

describe('importação no banco', () => {
  let e
  beforeEach(async () => { e = await boot() })
  const parse = () => parseEditalJson(FILE)

  it('cadastra concurso, 6 disciplinas, hierarquia, datas e estrutura da prova', async () => {
    const r = parse(); const out = await e.importJson(r.data, { hash: r.summary.hash, fileName: 'ipam.json' })
    expect(out.topics).toBe(78 + 305); expect(out.stages).toBe(25)
    const c = useConcursoStore()
    expect(c.contests).toHaveLength(1); expect(c.current.name).toMatch(/IPAM|Instituto/)
    expect(c.current.examStructure).toHaveLength(6)
    const esp = c.current.examStructure.find((x) => x.points === 100); expect(esp).toMatchObject({ questions: 50, weight: 2 })
    expect(useSubjectsStore().items).toHaveLength(6)
    const topics = await getAll('syllabus')
    expect(topics.filter((t) => !t.parentId)).toHaveLength(78)
    expect(topics.every((t) => t.status === 'not_started' && t.matchState === 'pending')).toBe(true)
    const crase = topics.find((t) => t.name === 'Crase'); expect(topics.filter((t) => t.parentId === crase.id).map((t) => t.name)).toEqual(['Emprego do sinal indicativo de crase.'])
    const st = e.myStages; expect(st).toHaveLength(25)
    expect(st.find((s) => s.name === 'Realização da prova objetiva')).toMatchObject({ key: 'prova_objetiva', startDate: '2027-02-21', status: 'not_started' })
    expect(c.topics).toHaveLength(383) // aparecem no acompanhamento existente
    await c.updateTopic(crase.id, { status: 'studying' }); expect(c.progress.total ?? 383).toBeGreaterThan(0)
  })

  it('segunda importação do mesmo arquivo é detectada e a nova versão não sobrescreve nada', async () => {
    const r = parse(); await e.importJson(r.data, { hash: r.summary.hash })
    const c = useConcursoStore(); const first = c.contests[0]
    const crase = c.syllabus.find((t) => t.name === 'Crase'); await c.updateTopic(crase.id, { status: 'mastered' })
    const dups = findDuplicates(r.data, c.contests, r.summary.hash); expect(dups[0].kind).toBe('identical')
    expect(findDuplicates({ ...r.data, key: r.data.key }, c.contests, 'outro')[0].kind).toBe('same_key')
    await e.importJson(r.data, { mode: 'version', hash: r.summary.hash, versionOf: first.id })
    expect(c.contests).toHaveLength(2); expect(c.contests[1].name).toMatch(/versão 2/); expect(c.contests[1].versionOf).toBe(first.id)
    expect(useSubjectsStore().items).toHaveLength(6) // matérias reutilizadas
    expect(c.syllabus.find((t) => t.id === crase.id).status).toBe('mastered') // original intacto
    expect((await getAll('syllabus')).length).toBe(2 * 383)
  })

  it('preserva dados existentes (matéria, estudo e concurso manual)', async () => {
    const subjects = useSubjectsStore(); const lp = await subjects.add('Língua Portuguesa')
    const study = await useStudiesStore().add({ date: todayStr(), subjectId: lp.id, topic: 'Crase', notes: '', minutes: 30 }, [])
    const c = useConcursoStore(); await c.saveContest({ name: 'Manual', role: 'X', board: 'Y' })
    const before = JSON.stringify(await getAll('studies'))
    const r = parse(); await e.importJson(r.data, { hash: r.summary.hash })
    expect(JSON.stringify(await getAll('studies'))).toBe(before)
    expect(subjects.items.filter((s) => s.name === 'Língua Portuguesa')).toHaveLength(1)
    expect(subjects.items.find((s) => s.name === 'Língua Portuguesa').id).toBe(lp.id)
    expect(study.id).toBeTruthy(); expect(c.contests.some((x) => x.name === 'Manual')).toBe(true)
  })

  it('falha na gravação não deixa estado parcial (transação atômica)', async () => {
    const r = parse(); r.data.stages[3].startDate = undefined; r.data.subjects[2].items[5].text = () => {} // função não clonável → aborta
    await expect(e.importJson(r.data, { hash: 'h' })).rejects.toBeTruthy()
    expect(await getAll('contests')).toHaveLength(0); expect(await getAll('syllabus')).toHaveLength(0); expect(await getAll('subjects')).toHaveLength(0); expect(await getAll('contestStages')).toHaveLength(0)
  })

  it('exporta e reimporta (round-trip) preservando estrutura, pesos e status', async () => {
    const r = parse(); await e.importJson(r.data, { hash: r.summary.hash })
    const c = useConcursoStore(); const t = c.syllabus.find((x) => x.name === 'Crase'); await c.updateTopic(t.id, { status: 'studied' })
    const out = e.exportJson(); expect(out.formato).toBe('revisoes-concursos/edital')
    const again = parseEditalJson(JSON.stringify(out)); expect(again.ok).toBe(true)
    expect(again.summary).toMatchObject({ disciplines: 6, contents: 78, subtopics: 305, stages: 25 })
    expect(again.data.subjects.map((s) => s.points)).toEqual([10, 5, 5, 5, 5, 100])
    expect(again.data.subjects[0].items.find((i) => i.text === 'Crase').status).toBe('studied')
  })

  it('backup inclui o concurso importado e restaura', async () => {
    const r = parse(); await e.importJson(r.data, { hash: r.summary.hash })
    const b = JSON.parse(JSON.stringify(await buildBackup())); await restoreBackup(b)
    expect((await getAll('contests'))[0].examStructure).toHaveLength(6); expect(await getAll('syllabus')).toHaveLength(383)
  })
})
