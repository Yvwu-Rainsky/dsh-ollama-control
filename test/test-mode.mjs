// setRuleMode 的专项测试：只改头部，正文必须字节级不变。
// 运行: node test-mode.mjs
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-'))
process.env.OLLAMA_PROMPTS_DIR = tmp

const mod = await import(pathToFileURL(path.resolve(import.meta.dirname, '..', 'index.js')).href)
const routes = new Map()
mod.apply({
  effect: f => f(),
  webServer: { register: d => { routes.set(d.path, d.handler); return () => {} } },
})

function mkReq(p, method = 'GET') {
  const b = p === undefined ? [] : [Buffer.from(JSON.stringify(p), 'utf8')]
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
async function POST(p) {
  const { c, res } = mkRes()
  await routes.get('/ollama-console/prompts')(mkReq(p, 'POST'), res)
  return { status: c.status, ...JSON.parse(c.body) }
}

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`) }
  catch (e) { fail++; console.log(`  ✗ ${name}`); console.log(`      ${e.message}`) }
}

// 造一份大正文，含各种特殊字符
const BODY = [
  '你是测试助手。',
  '',
  '包含 "双引号" 和 C:\\Windows\\path 以及 { JSON }',
  '第三行\t有制表符',
  '',
  '结尾。',
].join('\n') + '\n' + '长内容。'.repeat(500)

fs.writeFileSync(path.join(tmp, 'big.txt'), BODY, 'utf8')

await test('初始状态是 prepend，文件名即模型', async () => {
  const doc = await GET()
  const r = doc.rules.find(x => x.model === 'big')
  assert.equal(r.mode, 'prepend')
  assert.equal(r.prompt, BODY)
})

await test('切成 append：只能看头部变化', async () => {
  const r = await POST({ action: 'setmode', model: 'big', mode: 'append' })
  assert.equal(r.status, 200)
  const raw = fs.readFileSync(path.join(tmp, 'big.txt'), 'utf8')
  assert.equal(raw, `#mode: append\n${BODY}`, '只应插入一行头部')
})

await test('切成 replace', async () => {
  await POST({ action: 'setmode', model: 'big', mode: 'replace' })
  const raw = fs.readFileSync(path.join(tmp, 'big.txt'), 'utf8')
  assert.equal(raw, `#mode: replace\n${BODY}`)
})

await test('正文一字不差', async () => {
  const doc = await GET()
  const r = doc.rules.find(x => x.model === 'big')
  assert.equal(r.prompt, BODY, '正文必须完全一致')
  assert.equal(r.prompt.length, BODY.length)
})

await test('切回 prepend 会移除头部', async () => {
  await POST({ action: 'setmode', model: 'big', mode: 'prepend' })
  const raw = fs.readFileSync(path.join(tmp, 'big.txt'), 'utf8')
  assert.equal(raw, BODY, 'prepend 时不该有任何头部')
})

await test('反复切换不累积头部', async () => {
  for (const m of ['append', 'replace', 'prepend', 'append', 'prepend']) {
    await POST({ action: 'setmode', model: 'big', mode: m })
  }
  const raw = fs.readFileSync(path.join(tmp, 'big.txt'), 'utf8')
  assert.equal(raw, BODY, '不应残留 #mode 行')
  assert.equal((raw.match(/#mode:/g) || []).length, 0)
})

await test('通配规则切换时保留 #model 行', async () => {
  fs.writeFileSync(path.join(tmp, 'wild.txt'), '#model: qwen2.5-3b-*\n通配正文', 'utf8')
  await POST({ action: 'setmode', model: 'qwen2.5-3b-*', mode: 'replace', file: 'wild.txt' })
  const raw = fs.readFileSync(path.join(tmp, 'wild.txt'), 'utf8')
  assert.match(raw, /^#model: qwen2.5-3b-\*\n#mode: replace\n通配正文$/, raw)
})

await test('通配切回 prepend 仍保留 #model', async () => {
  await POST({ action: 'setmode', model: 'qwen2.5-3b-*', mode: 'prepend', file: 'wild.txt' })
  const raw = fs.readFileSync(path.join(tmp, 'wild.txt'), 'utf8')
  assert.equal(raw, '#model: qwen2.5-3b-*\n通配正文')
})

await test('不存在文件返回错误', async () => {
  const r = await POST({ action: 'setmode', model: 'ghost', mode: 'append' })
  assert.equal(r.status, 400)
  assert.match(r.error, /不存在/)
})

await test('非法模型名被拒绝', async () => {
  const r = await POST({ action: 'setmode', model: 'a/b', mode: 'append' })
  assert.equal(r.status, 400)
})

await test('非法 mode 回落到 prepend', async () => {
  fs.writeFileSync(path.join(tmp, 'fallback.txt'), 'X', 'utf8')
  await POST({ action: 'setmode', model: 'fallback', mode: 'bogus' })
  const doc = await GET()
  assert.equal(doc.rules.find(x => x.model === 'fallback').mode, 'prepend')
})

await test('33KB 正文切换后长度不变', async () => {
  const big = '很长的提示词内容。\n'.repeat(1600) // ~33KB
  fs.writeFileSync(path.join(tmp, 'huge.txt'), big, 'utf8')
  const before = fs.statSync(path.join(tmp, 'huge.txt')).size

  await POST({ action: 'setmode', model: 'huge', mode: 'replace' })
  const after = fs.statSync(path.join(tmp, 'huge.txt')).size
  assert.equal(after - before, '#mode: replace\n'.length, '只应增加头部长度')

  await POST({ action: 'setmode', model: 'huge', mode: 'prepend' })
  assert.equal(fs.statSync(path.join(tmp, 'huge.txt')).size, before, '切回后应恢复原大小')

  const doc = await GET()
  assert.equal(doc.rules.find(x => x.model === 'huge').prompt, big)
})

await test('响应回显的 mode 正确', async () => {
  const r = await POST({ action: 'setmode', model: 'big', mode: 'append' })
  const rule = (r.rules || []).find(x => x.model === 'big')
  assert.equal(rule.mode, 'append')
})

await test('切换后代理能读到新 mode（模拟适配器解析）', async () => {
  await POST({ action: 'setmode', model: 'big', mode: 'replace' })
  const raw = fs.readFileSync(path.join(tmp, 'big.txt'), 'utf8')
  const firstLine = raw.split('\n')[0]
  assert.equal(firstLine, '#mode: replace')
})

fs.rmSync(tmp, { recursive: true, force: true })

console.log(`\n  ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
