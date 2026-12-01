// 用真实插件路由，验证提示词注入的真实往返。
// 运行: node test/test-real.mjs
//
// 在临时目录里自建文件，不碰任何已有提示词。
// 注入位置固定为 prepend：我们的提示词在前，原有 system 在后。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'real-'))
process.env.OLLAMA_PROMPTS_DIR = workDir

const TARGET_FILE = 'e2e-model.txt'
const MODEL = 'e2e-model'
const TARGET = path.join(workDir, TARGET_FILE)
const BODY = '这是一个用于测试往返的正文。\n第二行。\n'
fs.writeFileSync(TARGET, BODY, 'utf8')

const mod = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'index.js')).href)
const routes = new Map()
mod.apply({
  effect: f => f(),
  webServer: { register: d => { routes.set(d.path, d.handler); return () => {} } },
})

function mkReq(payload, method = 'GET') {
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
  return Object.assign({ status: c.status }, JSON.parse(c.body))
}

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ── 读：手写的文件能被读到 ───────────────────────────────────────────────────
const doc0 = await GET()
check('读到 1 条规则', doc0.rules.length === 1)
check('模型名取自文件名', doc0.rules[0].model === MODEL)
check('正文完整', doc0.rules[0].prompt === BODY)
check('不再有 mode 字段', doc0.rules[0].mode === undefined)

// ── 写：保存覆盖，正文原样落盘（无头部）──────────────────────────────────────
await POST({ action: 'save', model: MODEL, prompt: '新的正文内容' })
const afterSave = fs.readFileSync(TARGET, 'utf8')
check('保存成功后文件只含正文', afterSave === '新的正文内容', JSON.stringify(afterSave))
check('没有 #mode 头', !afterSave.includes('#mode'))

// ── 通配规则会写 #model 头 ───────────────────────────────────────────────────
await POST({ action: 'save', model: 'wild-*', prompt: '通配正文' })
const wildDoc = await GET()
const wild = wildDoc.rules.find(r => r.model === 'wild-*')
check('通配规则被读回', Boolean(wild))
check('通配正文正确', wild && wild.prompt === '通配正文')

// ── 多行正文原样保留 ─────────────────────────────────────────────────────────
const multi = '第一行\n第二行\n\n第四行'
await POST({ action: 'save', model: MODEL, prompt: multi })
check('多行正文一字不差', fs.readFileSync(TARGET, 'utf8') === multi)

// ── 删除 ─────────────────────────────────────────────────────────────────────
await POST({ action: 'delete', model: MODEL })
check('删除后文件不存在', !fs.existsSync(TARGET))
const docEnd = await GET()
check('删除后读不到该规则', !docEnd.rules.some(r => r.model === MODEL))

console.log(`\n  ${pass} passed, ${fail} failed\n`)

fs.rmSync(workDir, { recursive: true, force: true })
process.exit(fail === 0 ? 0 : 1)
