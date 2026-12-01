// 验证 /ollama-console/open 能按文件名打开，覆盖通配规则的情况。
// 运行: node test-open.mjs
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'open-'))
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
async function POST(route, payload) {
  const { c, res } = mkRes()
  await route(mkReq(payload, 'POST'), res)
  const parsed = JSON.parse(c.body)
  return Object.assign({ status: c.status }, parsed)
}

const openRoute = routes.get('/ollama-console/open')

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`) }
  catch (e) { fail++; console.log(`  ✗ ${name}`); console.log(`      ${e.message}`) }
}

await test('按文件名的确切路径打开（通配规则场景）', async () => {
  // A wildcard rule lives in an arbitrary file name.
  fs.writeFileSync(path.join(tmp, 'my-wild.txt'), '#model: qwen2.5-3b-*\n正文', 'utf8')
  const r = await POST(openRoute, { file: 'my-wild.txt' })
  assert.equal(r.status, 200, JSON.stringify(r))
  assert.ok(r.file.endsWith('my-wild.txt'))
})

await test('按模型名打开普通规则', async () => {
  fs.writeFileSync(path.join(tmp, 'plain-model.txt'), '正文', 'utf8')
  const r = await POST(openRoute, { model: 'plain-model' })
  assert.equal(r.status, 200, JSON.stringify(r))
  assert.ok(r.file.endsWith('plain-model.txt'))
})

await test('文件名优先于模型名', async () => {
  fs.writeFileSync(path.join(tmp, 'real-file.txt'), '#model: other\n正文', 'utf8')
  // model says "other", but the file says real-file.txt — the file wins.
  const r = await POST(openRoute, { model: 'other', file: 'real-file.txt' })
  assert.equal(r.status, 200)
  assert.ok(r.file.endsWith('real-file.txt'))
})

await test('不存在的文件返回 404', async () => {
  const r = await POST(openRoute, { file: 'nope.txt' })
  assert.equal(r.status, 404)
  assert.match(r.error, /不存在/)
})

await test('拒绝路径穿越', async () => {
  const r = await POST(openRoute, { file: '../../etc/passwd.txt' })
  // basename() strips the traversal, so it resolves inside PROMPTS_DIR and 404s.
  assert.equal(r.status, 404, JSON.stringify(r))
})

await test('拒绝非 .txt', async () => {
  const r = await POST(openRoute, { file: 'evil.exe' })
  assert.equal(r.status, 400)
  assert.match(r.error, /不合法/)
})

await test('打开目录', async () => {
  const r = await POST(openRoute, { target: 'dir' })
  assert.equal(r.status, 200)
})

await new Promise(r => setTimeout(r, 700))
fs.rmSync(tmp, { recursive: true, force: true })

console.log(`\n  ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
