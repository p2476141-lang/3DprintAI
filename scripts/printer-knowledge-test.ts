import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KnowledgeRepository } from '../src/main/services/knowledge'

const file = join(process.cwd(), 'resources', 'knowledge', 'printers.json')
const pack = JSON.parse(readFileSync(file, 'utf8')) as { articles: Array<{ id: string; printerModels: string[]; source: { url: string; official: boolean } }> }
if (!Array.isArray(pack.articles) || pack.articles.length < 6) throw new Error('printer knowledge pack is too small')
for (const article of pack.articles) {
  if (!/^https:\/\//.test(article.source.url)) throw new Error(`non-HTTPS source: ${article.id}`)
  if (!article.source.official) throw new Error(`non-official source: ${article.id}`)
  if (!article.printerModels.length) throw new Error(`no models: ${article.id}`)
}

async function main(): Promise<void> {
  const repo = new KnowledgeRepository(join(process.cwd(), 'resources'))
  const results = await repo.search('пропуски пластика первый слой QIDI', 'qidi-x-max-3')
  console.log(results.map((item) => `${item.kind}:${item.id}`))
  if (!results.some((item) => item.id === 'printer-qidi-x-max-3')) throw new Error('QIDI article was not found')
  const prusa = await repo.search('PrusaLink первый слой', 'prusa-mk4s')
  if (!prusa.some((item) => item.id === 'printer-prusa-mk4s')) throw new Error('Prusa article was not found')
  console.log(`printer-knowledge=ok articles=${pack.articles.length}`)
}

void main()
