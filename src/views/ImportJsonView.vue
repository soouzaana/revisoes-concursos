<script setup>
import { computed, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { ArrowLeft, FileJson, ShieldCheck, AlertTriangle, Check, Download, ChevronRight } from 'lucide-vue-next'
import { useConcursoStore } from '../stores/concurso'
import { useEditalStore } from '../stores/edital'
import { useToast } from '../composables/useToast'
import { parseEditalJson, findDuplicates } from '../services/jsonEdital'
import { STAGE_TYPES } from '../services/stageEngine'
import { formatDate } from '../utils/date'
import { plain } from '../utils/plain'
import PageHeader from '../components/ui/PageHeader.vue'

const router = useRouter(), concurso = useConcursoStore(), edital = useEditalStore(), toast = useToast()
const step = ref('upload') // upload | preview | saving
const file = ref(null), fileName = ref(''), problems = ref([]), warnings = ref([]), parsed = ref(null), dups = ref([]), mode = ref('new'), open = ref({})
const busy = ref(false)

const MAX = 5 * 1024 * 1024
async function load(text, name) {
  problems.value = []; warnings.value = []; parsed.value = null; fileName.value = name
  const r = parseEditalJson(text)
  warnings.value = r.warnings || []
  if (!r.ok) { problems.value = r.errors; step.value = 'upload'; return }
  parsed.value = r
  dups.value = findDuplicates(r.data, concurso.contests, r.summary.hash)
  mode.value = 'new'; open.value = {}; step.value = 'preview'
}
async function pick(e) {
  const f = e.target.files?.[0]; file.value = f || null; problems.value = []
  if (!f) return
  if (!/\.json$/i.test(f.name)) { problems.value = [{ path: f.name, message: 'Selecione um arquivo com extensão .json.' }]; return }
  if (f.size > MAX) { problems.value = [{ path: f.name, message: 'Arquivo grande demais (máximo 5 MB).' }]; return }
  if (!f.size) { problems.value = [{ path: f.name, message: 'O arquivo está vazio.' }]; return }
  try { await load(await f.text(), f.name) } catch (err) { problems.value = [{ path: f.name, message: `Não foi possível ler o arquivo: ${err.message}` }] }
}
async function useExample() {
  try {
    const res = await fetch('./exemplos/ipam-tecnico-informatica.json'); if (!res.ok) throw new Error('exemplo indisponível')
    await load(await res.text(), 'ipam-tecnico-informatica.json')
  } catch (err) { problems.value = [{ path: 'exemplo', message: `Não foi possível abrir o exemplo: ${err.message}` }] }
}
const identical = computed(() => dups.value.some((d) => d.kind === 'identical'))
const canConfirm = computed(() => parsed.value && !busy.value && (!dups.value.length || (mode.value === 'version' && !identical.value)))
const d = computed(() => parsed.value?.data)
const totalPts = computed(() => (d.value?.subjects || []).reduce((a, s) => a + (s.points || 0), 0))
const totalQ = computed(() => (d.value?.subjects || []).reduce((a, s) => a + (s.questions || 0), 0))
const fmtRange = (s) => (!s.startDate ? 'A definir' : s.endDate && s.endDate !== s.startDate ? `${formatDate(s.startDate)} a ${formatDate(s.endDate)}` : formatDate(s.startDate))
const tops = (s) => s.items.filter((i) => i.depth === 0)
const subs = (s, idx) => { const out = []; for (let i = idx + 1; i < s.items.length && s.items[i].depth === 1; i++) out.push(s.items[i]); return out }

async function confirm() {
  if (!canConfirm.value) return
  busy.value = true; step.value = 'saving'
  try {
    const base = dups.value.find((x) => x.kind !== 'identical')?.contest
    const r = await edital.importJson(plain(d.value), { mode: dups.value.length ? 'version' : 'new', hash: parsed.value.summary.hash, fileName: fileName.value, versionOf: dups.value.length ? base?.id : null })
    toast.ok(`Importado: ${r.topics} assunto(s) e ${r.stages} data(s)`)
    router.push('/concurso/edital')
  } catch (e) { toast.error(`Nada foi gravado. ${e.message}`); step.value = 'preview' } finally { busy.value = false }
}
function cancel() { step.value = 'upload'; parsed.value = null; file.value = null; problems.value = [] }
void ChevronRight; void STAGE_TYPES
</script>

<template>
  <PageHeader title="Importar edital (JSON)" subtitle="Cadastre concurso, disciplinas, conteúdos e datas de uma vez, a partir de um arquivo .json.">
    <RouterLink to="/concurso/edital" class="btn-line btn-sm"><ArrowLeft :size="14" /> Voltar ao edital</RouterLink>
  </PageHeader>

  <section v-if="step === 'upload'" class="space-y-4">
    <div class="panel flex gap-3 p-4 text-sm"><ShieldCheck :size="20" class="mt-0.5 shrink-0 text-ok" /><p><b>O arquivo é lido neste aparelho.</b> Nada é enviado a servidores. O arquivo é validado e você vê uma prévia antes de confirmar; nada existente é apagado nem sobrescrito.</p></div>
    <div class="panel space-y-4 p-5">
      <div>
        <label class="label" for="json-file">Arquivo .json do edital</label>
        <input id="json-file" type="file" accept="application/json,.json" class="field" data-testid="json-input" @change="pick" />
      </div>
      <div v-if="problems.length" class="rounded-xl bg-danger-soft p-3 text-sm text-danger" role="alert" data-testid="json-errors">
        <p class="mb-1 flex items-center gap-2 font-semibold"><AlertTriangle :size="16" /> Não foi possível importar este arquivo</p>
        <ul class="max-h-60 list-disc space-y-0.5 overflow-auto pl-5 text-xs"><li v-for="(p, i) in problems" :key="i"><code>{{ p.path }}</code>: {{ p.message }}</li></ul>
      </div>
      <div class="flex flex-wrap gap-2">
        <button class="btn-line btn-sm" data-testid="use-example" @click="useExample"><FileJson :size="14" /> Usar exemplo do IPAM</button>
        <a class="btn-line btn-sm" href="./exemplos/ipam-tecnico-informatica.json" download="ipam-tecnico-informatica.json"><Download :size="14" /> Baixar JSON de exemplo (modelo)</a>
      </div>
    </div>
  </section>

  <section v-else-if="d" class="space-y-6" data-testid="json-preview">
    <div v-if="dups.length" class="panel space-y-3 border-warn/60 p-4 text-sm" data-testid="json-duplicate">
      <p class="flex items-center gap-2 font-semibold text-warn"><AlertTriangle :size="16" /> Possível duplicidade</p>
      <ul class="list-disc pl-5 text-xs"><li v-for="x in dups" :key="x.contest.id"><b>{{ x.contest.name }}</b> — {{ x.label }}</li></ul>
      <p v-if="identical" class="text-xs text-mute">Importar o mesmo arquivo de novo criaria um duplicado silencioso, então só é possível cancelar.</p>
      <div v-else class="space-y-1">
        <label class="flex items-center gap-2"><input v-model="mode" type="radio" value="cancel" /> Cancelar a importação</label>
        <label class="flex items-center gap-2"><input v-model="mode" type="radio" value="version" data-testid="mode-version" /> Importar como <b>nova versão</b> (o concurso e o histórico existentes ficam intactos)</label>
      </div>
    </div>

    <div class="panel p-5">
      <h2 class="mb-3 font-display text-lg font-bold">{{ d.contest.name }}</h2>
      <dl class="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        <div><dt class="inline text-mute">Instituição: </dt><dd class="inline">{{ d.contest.organ || '—' }}</dd></div>
        <div><dt class="inline text-mute">Banca: </dt><dd class="inline">{{ d.contest.board || '—' }}</dd></div>
        <div><dt class="inline text-mute">Cargo: </dt><dd class="inline">{{ d.contest.role }}{{ d.contest.roleCode ? ` (${d.contest.roleCode})` : '' }}{{ d.contest.level ? ` · nível ${d.contest.level}` : '' }}</dd></div>
        <div><dt class="inline text-mute">Edital: </dt><dd class="inline">{{ d.contest.editalNumber || '—' }}{{ d.contest.publishedAt ? ` · publicado em ${formatDate(d.contest.publishedAt)}` : '' }}</dd></div>
        <div><dt class="inline text-mute">Data da prova: </dt><dd class="inline">{{ d.contest.examDate ? formatDate(d.contest.examDate) : 'A definir' }}{{ d.contest.exam.shift ? ` · ${d.contest.exam.shift}` : '' }}</dd></div>
        <div><dt class="inline text-mute">Prova: </dt><dd class="inline">{{ d.contest.exam.type || '—' }} · {{ d.contest.exam.totalQuestions ?? totalQ }} questões · {{ d.contest.exam.totalPoints ?? totalPts }} pontos</dd></div>
      </dl>
      <p class="mt-3 text-sm" data-testid="json-counts"><b>{{ parsed.summary.disciplines }}</b> disciplinas · <b>{{ parsed.summary.contents }}</b> conteúdos · <b>{{ parsed.summary.subtopics }}</b> subtópicos · <b>{{ parsed.summary.stages }}</b> datas importantes</p>
      <ul v-if="warnings.length" class="mt-3 list-disc space-y-0.5 rounded-lg bg-warn-soft p-3 pl-7 text-xs text-warn"><li v-for="(w, i) in warnings" :key="i">{{ w }}</li></ul>
    </div>

    <div>
      <h3 class="mb-2 font-display font-bold">Estrutura da prova</h3>
      <div class="panel overflow-x-auto"><table class="w-full text-sm">
        <thead class="text-left text-xs text-mute"><tr><th class="p-2.5">Disciplina</th><th class="p-2.5 text-right">Questões</th><th class="p-2.5 text-right">Peso</th><th class="p-2.5 text-right">Pontos</th></tr></thead>
        <tbody><tr v-for="s in d.subjects" :key="s.extId" class="border-t border-line"><td class="p-2.5">{{ s.name }}</td><td class="p-2.5 text-right">{{ s.questions ?? '—' }}</td><td class="p-2.5 text-right">{{ s.weight ?? '—' }}</td><td class="p-2.5 text-right">{{ s.points ?? '—' }}</td></tr></tbody>
        <tfoot><tr class="border-t border-line font-semibold"><td class="p-2.5">Total</td><td class="p-2.5 text-right">{{ totalQ }}</td><td class="p-2.5 text-right">—</td><td class="p-2.5 text-right">{{ totalPts }}</td></tr></tfoot>
      </table></div>
    </div>

    <div>
      <h3 class="mb-2 font-display font-bold">Datas importantes</h3>
      <ul class="panel divide-y divide-line text-sm"><li v-for="(s, i) in d.stages" :key="i" class="flex justify-between gap-3 px-4 py-2"><span>{{ s.name }}</span><span class="shrink-0 text-mute">{{ fmtRange(s) }}</span></li><li v-if="!d.stages.length" class="px-4 py-3 text-mute">Nenhuma data no arquivo.</li></ul>
    </div>

    <div>
      <h3 class="mb-2 font-display font-bold">Conteúdo programático</h3>
      <div class="space-y-2">
        <details v-for="s in d.subjects" :key="s.extId" class="panel p-3" data-testid="preview-discipline">
          <summary class="cursor-pointer text-sm font-semibold">{{ s.name }} <span class="font-normal text-mute">· {{ tops(s).length }} conteúdos · {{ s.items.length - tops(s).length }} subtópicos</span></summary>
          <ol class="mt-2 space-y-1 text-sm">
            <li v-for="(t, i) in s.items.map((x, k) => ({ x, k })).filter((e) => e.x.depth === 0)" :key="t.x.extId">
              <span class="font-medium">{{ i + 1 }}. {{ t.x.text }}</span>
              <ul class="ml-5 list-disc text-xs text-mute"><li v-for="u in subs(s, t.k)" :key="u.extId">{{ u.text }}</li></ul>
            </li>
          </ol>
        </details>
      </div>
    </div>

    <div class="flex flex-wrap gap-2">
      <button class="btn-primary" :disabled="!canConfirm" data-testid="confirm-json" @click="confirm"><Check :size="16" /> {{ dups.length ? 'Importar como nova versão' : 'Confirmar importação' }}</button>
      <button class="btn-line" data-testid="cancel-json" @click="cancel">Cancelar</button>
    </div>
  </section>
  <p v-if="step === 'saving'" class="text-sm text-mute">Gravando…</p>
</template>
