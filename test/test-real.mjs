// 用真实插件路由，对真实生产文件做一次 mode 切换往返。
// 运行: node test-real.mjs
// 指定目标文件: 设置 TEST_PROMPT_FILE 环境变量，或用 OLLAMA_HOME 指向安装目录。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const OLLAMA_HOME = process.env.OLLAMA_HOME || 'D:\\Ollama'
const PROMPTS_DIR = process.env.OLLAMA_PROMPTS_DIR || path.join(OLLAMA_HOME, 'prompts')

// 优先用显式指定的文件；否则挑目录里第一个 .txt，这样任何环境都能跑。
function pickTarget() {
  if (process.env.TEST_PROMPT_FILE) return process.env.TEST_PROMPT_FILE
  try {
    const first = fs
      .readdirSync(PROMPTS_DIR)
      .filter(n => n.endsWith('.txt'))
      .sort()[0]
    return first ? path.join(PROMPTS_DIR, first) : null
  } catch {
    return null
  }
}

const TARGET = pickTarget()
const TARGET_FILE = TARGET ? path.basename(TARGET) : ''
const MODEL = TARGET_FILE.replace(/\.txt$/, '')

if (!TARGET || !fs.existsSync(TARGET)) {
  console.log(`  · 跳过：${PROMPTS_DIR} 下没有 .txt 文件`)
  console.log(`    先新建一个提示词文件，或设置 TEST_PROMPT_FILE 指定目标。`)
  process.exit(0)
}

const beforeSize = fs.statSync(TARGET).size
const beforeText = fs.readFileSync(TARGET, 'utf8')

const mod = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'index.js')).href)
const routes = new Map()
mod.apply({
  effect: f => f(),
  webServer: { register: d => { routes.set(d.path, d.handler); return () => {} } },
})

function mkReq(payload, method = 'GET') {
  // GET has no body; only encode when a payload is actually supplied.
  const b = payload === undefined ? [] : [Buffer.from(JSON.stringify(payload), 'utf8')]
  return { method, async *[Symbol.asyncIterator]() { for (const x of b) yield x } }
}
function mkRes() {
  const c = { status: 0, body: '' }
  return { c, res: { writeHead(s) { c.status = s }, end(b) { c.body = b ?? '' } } }
}
async function GET() {
  const { c, res } = mkRes()
  await routes.get('/ollama-console/prompts')(mkReq(), res)
  return JSON.parse(c.body)
}
async function POST(payload) {
  const { c, res } = mkRes()
  await routes.get('/ollama-console/prompts')(mkReq(payload, 'POST'), res)
  const parsed = JSON.parse(c.body)
  return Object.assign({ status: c.status }, parsed)
}

let pass = 0, fail = 0
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

console.log(`\n  生产文件 ${beforeSize} 字节\n`)

// ── 切到 append ────────────────────────────────────────────────────────────
const r1 = await POST({
  action: 'setmode', model: MODEL, mode: 'append', file: TARGET_FILE,
})
check('切 append 返回 200', r1.status === 200, `status=${r1.status}`)

const afterAppend = fs.readFileSync(TARGET, 'utf8')
check('头部多了 #mode: append',
  afterAppend.startsWith('#mode: append\n'), afterAppend.slice(0, 30).replace(/\n/g, '\\n'))
check('只增加 15 字节',
  fs.statSync(TARGET).size === beforeSize + '#mode: append\n'.length,
  `${beforeSize} -> ${fs.statSync(TARGET).size}`)

const doc1 = await GET()
const rule1 = (doc1.rules || []).find(r => r.model === MODEL)
check('GET 回显 mode=append', rule1 && rule1.mode === 'append', rule1 && rule1.mode)
check('正文一字未变',
  rule1 && rule1.prompt === beforeText,
  rule1 ? `原 ${beforeText.length} vs 现 ${rule1.prompt.length}` : 'missing')

// ── 切到 replace ───────────────────────────────────────────────────────────
await POST({ action: 'setmode', model: MODEL, mode: 'replace', file: TARGET_FILE })
const afterReplace = fs.readFileSync(TARGET, 'utf8')
check('replace 头部正确',
  afterReplace.startsWith('#mode: replace\n'))
check('正文仍完整',
  afterReplace.slice('#mode: replace\n'.length) === beforeText)

// ── 切回 prepend，应完全复原 ───────────────────────────────────────────────
await POST({ action: 'setmode', model: MODEL, mode: 'prepend', file: TARGET_FILE })
const restored = fs.readFileSync(TARGET, 'utf8')
check('切回后字节完全一致', restored === beforeText)
check('切回后大小一致', fs.statSync(TARGET).size === beforeSize)

// ── 广告器视角：头部能被正确解析 ───────────────────────────────────────────
check('首行无残留 #mode', !restored.startsWith('#mode:'))

console.log(`\n  ${pass} passed, ${fail} failed\n`)
process.exit(fail === 0 ? 0 : 1)
