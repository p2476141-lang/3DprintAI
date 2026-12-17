import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

interface Catalog {
  version: number
  updatedAt: string
  procedures: Array<{
    id: string
    title: string
    printerModels: string[]
    steps: Array<{ id: string; images: Array<{ path: string; sourceUrl: string }> }>
    source: { url: string; official: boolean; lastChecked: string }
  }>
  articles: Array<{ id: string; source: { url: string } }>
  tasks: Array<{ id: string; printerModels: string[]; procedureId: string; sourceUrl: string; kind: string }>
}

const root = join(process.cwd(), 'resources', 'knowledge')
const catalog = JSON.parse(readFileSync(join(root, 'catalog.json'), 'utf8')) as Catalog
const failures: string[] = []
const assert = (condition: unknown, message: string): void => {
  if (!condition) failures.push(message)
}

assert(catalog.version === 1, 'catalog.version должен быть 1')
assert(catalog.procedures.length >= 12, `ожидалось не менее 12 процедур, найдено ${catalog.procedures.length}`)
assert(catalog.tasks.length >= 14, `ожидалось не менее 14 регламентных задач, найдено ${catalog.tasks.length}`)

const ids = new Set<string>()
for (const procedure of catalog.procedures) {
  assert(!ids.has(procedure.id), `дубликат процедуры: ${procedure.id}`)
  ids.add(procedure.id)
  assert(/^https:\/\//.test(procedure.source.url), `источник процедуры не HTTPS: ${procedure.id}`)
  assert(/^\d{4}-\d{2}-\d{2}$/.test(procedure.source.lastChecked), `не указана дата проверки: ${procedure.id}`)
  assert(procedure.steps.length > 0, `в процедуре нет шагов: ${procedure.id}`)
  for (const step of procedure.steps) {
    for (const image of step.images ?? []) {
      const path = join(root, 'images', image.path)
      assert(existsSync(path), `нет изображения ${image.path} для ${procedure.id}/${step.id}`)
      assert(/^https:\/\//.test(image.sourceUrl), `нет HTTPS-источника изображения ${image.path}`)
      if (existsSync(path)) assert(statSync(path).size > 1000, `подозрительно маленькое изображение ${image.path}`)
    }
  }
}
for (const article of catalog.articles) {
  assert(!ids.has(article.id), `дубликат статьи: ${article.id}`)
  ids.add(article.id)
  assert(/^https:\/\//.test(article.source.url), `источник статьи не HTTPS: ${article.id}`)
}
const procedureIds = new Set(catalog.procedures.map((procedure) => procedure.id))
for (const task of catalog.tasks) {
  assert(procedureIds.has(task.procedureId), `задача ${task.id} ссылается на отсутствующую процедуру ${task.procedureId}`)
  assert(/^https:\/\//.test(task.sourceUrl), `задача ${task.id} без HTTPS-источника`)
  assert(['manufacturer', 'recommended'].includes(task.kind), `задача ${task.id} без типа регламента`)
}
for (const model of ['bambu-a1', 'bambu-a1-mini', 'bambu-x1c']) {
  assert(catalog.tasks.some((task) => task.printerModels.includes(model)), `нет регламентных задач для ${model}`)
}

if (failures.length > 0) {
  console.error('Knowledge test failed:')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(`Knowledge OK: procedures=${catalog.procedures.length}, articles=${catalog.articles.length}, tasks=${catalog.tasks.length}, images checked`)