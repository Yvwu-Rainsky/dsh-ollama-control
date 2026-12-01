// 前端编辑器的状态机测试。
// 这里复刻 PromptsTab 的关键逻辑（load / pick / update / commit / adopt），
// 用一个假的 React 状态容器跑真实后端，验证"保存 → 重开 → 数据还在"。
// 运行: node test-editor.mjs
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'editor-'))
process.env.OLLAMA_PROMPTS_DIR = tmp

// ─── 真实后端 ──────────────────────────────────────────────────────────────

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

// ─── 复刻组件状态机 ────────────────────────────────────────────────────────

/** 等价于 PromptsTab 的一次挂载生命周期。 */
function makeEditor() {
  let doc = null
  let selected = ''
  let draft = null
  let original = null
  let error = ''

  const adopt = (rule) => {
    const copy = rule
      ? { model: rule.model, mode: rule.mode || 'prepend', prompt: rule.prompt || '' }
      : null
    draft = copy
    original = copy ? { ...copy } : null
  }

  const same = (a, b) => Boolean(a && b)
    && a.model === b.model && a.mode === b.mode && a.prompt === b.prompt

  return {
    get doc() { return doc },
    get draft() { return draft },
    get original() { return original },
    get error() { return error },
    get dirty() { return draft && !same(draft, original) },
    get selected() { return selected },

    async load() {
      doc = await GET()
      error = doc.error || ''
      const rules = doc.rules || []
      const keep = rules.some(r => r.model === selected) ? selected : ''
      const target = keep || (rules.length ? rules[0].model : '')
      selected = target
      const rule = rules.find(r => r.model === target)
      adopt(rule)
    },

    pick(model) {
      selected = model
      error = ''
      adopt((doc.rules || []).find(r => r.model === model))
    },

    update(patch) {
      draft = { ...(draft || {}), ...patch }
    },

    newRule() {
      selected = ''
      error = ''
      draft = { model: '', mode: 'prepend', prompt: '' }
      original = null
    },

    async commit() {
      if (!draft) return
      const model = (draft.model || '').trim()
      if (!model) { error = '模型名不能为空'; return }
      if (!draft.prompt.trim()) { error = '提示词正文是空的'; return }
      const result = await POST({ action: 'save', model, mode: draft.mode, prompt: draft.prompt })
      const saved = (result.rules || []).find(r => r.model === model)
      if (!saved) { error = '保存后该规则不见了'; return }
      doc = result
      selected = model
      adopt(saved)
      error = ''
    },

    async remove() {
      if (!selected) return
      const result = await POST({ action: 'delete', model: selected })
      doc = result
      const next = (result.rules || []).length ? result.rules[0].model : ''
      selected = next
      adopt(next ? result.rules[0] : null)
    },

    async toggle(enabled) {
      doc = await POST({ action: 'toggle', enabled })
    },
  }
}

// ─── 框架 ──────────────────────────────────────────────────────────────────

let pass = 0, fail = 0
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  ✓ ${name}`) }
  catch (e) { fail++; console.log(`  ✗ ${name}`); console.log(`      e.message`.replace('e.message', e.message)) }
}

// ─── 核心场景：保存后重开，改动还在吗 ─────────────────────────────────────

await test('新建 → 保存 → 重开，内容还在', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.newRule()
  ed.update({ model: 'model-x', prompt: '这是 X 的提示词' })
  assert.equal(ed.dirty, true)
  await ed.commit()
  assert.equal(ed.error, '', '不应报错')
  assert.equal(ed.dirty, false, '保存后应不再是脏的')

  // 模拟关闭面板再打开 = 新组件实例
  const reopened = makeEditor()
  await reopened.load()
  assert.equal(reopened.draft.model, 'model-x')
  assert.equal(reopened.draft.prompt, '这是 X 的提示词')
})

await test('改注入方式 → 保存 → 重开，方式还在', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.pick('model-x')
  ed.update({ mode: 'replace' })
  await ed.commit()

  const reopened = makeEditor()
  await reopened.load()
  assert.equal(reopened.draft.mode, 'replace')
})

await test('改内容 → 保存 → 重开，内容还在', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.pick('model-x')
  ed.update({ prompt: '改过的内容，含"引号"和\n换行' })
  await ed.commit()

  const reopened = makeEditor()
  await reopened.load()
  assert.equal(reopened.draft.prompt, '改过的内容，含"引号"和\n换行')
})

await test('三条规则各自独立，改一条不影响其他', async () => {
  const ed = makeEditor()
  await ed.load()
  for (const m of ['iso-a', 'iso-b', 'iso-c']) {
    ed.newRule()
    ed.update({ model: m, prompt: `${m} 的内容` })
    await ed.commit()
  }
  ed.pick('iso-b')
  ed.update({ mode: 'append' })
  await ed.commit()

  const reopened = makeEditor()
  await reopened.load()
  const byModel = Object.fromEntries(reopened.doc.rules.map(r => [r.model, r]))
  assert.equal(byModel['iso-a'].mode, 'prepend', 'iso-a 不该被改动')
  assert.equal(byModel['iso-b'].mode, 'append')
  assert.equal(byModel['iso-c'].mode, 'prepend')
  assert.equal(byModel['iso-c'].prompt, 'iso-c 的内容')
})

await test('空正文被拒绝，不会清空原文件', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.pick('model-x')
  const before = fs.readFileSync(path.join(tmp, 'model-x.txt'), 'utf8')
  ed.update({ prompt: '   ' })
  await ed.commit()
  assert.match(ed.error, /空/)
  const after = fs.readFileSync(path.join(tmp, 'model-x.txt'), 'utf8')
  assert.equal(after, before, '文件不该被改动')
})

await test('空模型名被拒绝', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.newRule()
  ed.update({ model: '  ', prompt: '内容' })
  await ed.commit()
  assert.match(ed.error, /模型名/)
})

await test('撤销回到服务器版本', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.pick('model-x')
  const saved = ed.draft.prompt
  ed.update({ prompt: '临时改动' })
  assert.equal(ed.dirty, true)
  // 撤销 = adopt(original)
  ed.pick('model-x')
  assert.equal(ed.draft.prompt, saved)
  assert.equal(ed.dirty, false)
})

await test('删除后列表不再包含', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.pick('model-z')
  await ed.remove()
  const reopened = makeEditor()
  await reopened.load()
  assert.equal(reopened.doc.rules.some(r => r.model === 'model-z'), false)
})

await test('开关往返后状态保持', async () => {
  const ed = makeEditor()
  await ed.load()
  await ed.toggle(false)
  assert.equal(ed.doc.enabled, false)
  const reopened = makeEditor()
  await reopened.load()
  assert.equal(reopened.doc.enabled, false)
  await reopened.toggle(true)
  const again = makeEditor()
  await again.load()
  assert.equal(again.doc.enabled, true)
})

await test('多行 34KB 内容完整往返', async () => {
  const big = ('这是一行很长的提示词内容，用来测试大文本。\n'.repeat(800))
  const ed = makeEditor()
  await ed.load()
  ed.newRule()
  ed.update({ model: 'big-model', prompt: big })
  await ed.commit()
  assert.equal(ed.error, '')

  const reopened = makeEditor()
  await reopened.load()
  const rule = reopened.doc.rules.find(r => r.model === 'big-model')
  assert.equal(rule.prompt.length, big.length)
  assert.equal(rule.prompt, big)
})

await test('保存后选中项停在刚保存的规则上', async () => {
  const ed = makeEditor()
  await ed.load()
  ed.newRule()
  ed.update({ model: 'after-save', prompt: 'x' })
  await ed.commit()
  assert.equal(ed.selected, 'after-save')
  assert.equal(ed.draft.model, 'after-save')
})

await test('磁盘上的文件是纯文本，可直接手改', async () => {
  const file = path.join(tmp, 'after-save.txt')
  assert.equal(fs.readFileSync(file, 'utf8'), 'x')
  fs.writeFileSync(file, '我手动改的', 'utf8')
  const ed = makeEditor()
  await ed.load()
  assert.equal(ed.doc.rules.find(r => r.model === 'after-save').prompt, '我手动改的')
})

fs.rmSync(tmp, { recursive: true, force: true })

console.log(`\n  ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
