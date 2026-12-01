// 纯文本目录存储的测试：读写、通配、模式、热更新语义。
// 运行: node test-store.mjs
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// ─── 从 index.js 复制的纯逻辑（保持同步） ───────────────────────────────────

const PROMPTS_MAX_BYTES = 256 * 1024

function parseRuleFile(name, text) {
  const lines = text.split(/\r?\n/)
  let model = name.slice(0, -4)
  let mode = 'prepend'
  let consumed = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    const modelMatch = /^#\s*model\s*:\s*(.+)$/i.exec(line)
    const modeMatch = /^#\s*mode\s*:\s*(prepend|append|replace)\s*$/i.exec(line)
    if (modelMatch) { model = modelMatch[1].trim(); consumed = i + 1; continue }
    if (modeMatch) { mode = modeMatch[1].toLowerCase(); consumed = i + 1; continue }
    break
  }
  return { model, mode, prompt: lines.slice(consumed).join('\n') }
}

function fileNameFor(model) {
  const name = String(model || '').trim()
  if (!name) return { ok: false, error: '模型名不能为空' }
  const isPattern = name.includes('*')
  const safePart = isPattern ? name.replace(/\*/g, '_star_') : name
  if (/[\\/:?"<>|\x00-\x1f]/.test(safePart)) {
    return { ok: false, error: `模型名「${name}」含有不能用作文件名的字符` }
  }
  if (safePart === '.' || safePart === '..') return { ok: false, error: `模型名「${name}」不可用` }
  return { ok: true, file: `${safePart}.txt`, needsModelLine: isPattern }
}

function readPromptsFrom(dir) {
  let files
  try {
    files = fs.readdirSync(dir)
  } catch (error) {
    if (error.code === 'ENOENT') return { enabled: true, rules: [], dirMissing: true }
    return { enabled: true, rules: [], error: `读取目录失败: ${error.message}` }
  }
  const rules = []
  for (const name of files) {
    if (!name.toLowerCase().endsWith('.txt')) continue
    const full = path.join(dir, name)
    let text
    try {
      text = fs.readFileSync(full, 'utf8')
    } catch {
      continue
    }
    if (!text.trim()) continue
    const parsed = parseRuleFile(name, text)
    if (!parsed.prompt.trim()) continue
    rules.push({ id: parsed.model, model: parsed.model, label: '', mode: parsed.mode, prompt: parsed.prompt, file: name })
  }
  return { enabled: !fs.existsSync(path.join(dir, 'off')), rules }
}

function writeRuleTo(dir, rule) {
  const named = fileNameFor(rule.model)
  if (!named.ok) throw new Error(named.error)
  const text = rule.prompt || ''
  if (Buffer.byteLength(text, 'utf8') > PROMPTS_MAX_BYTES) throw new Error('超过上限')
  fs.mkdirSync(dir, { recursive: true })
  const mode = ['prepend', 'append', 'replace'].includes(rule.mode) ? rule.mode : 'prepend'
  const header = []
  if (named.needsModelLine) header.push(`#model: ${rule.model.trim()}`)
  if (mode !== 'prepend') header.push(`#mode: ${mode}`)
  const payload = header.length ? `${header.join('\n')}\n${text}` : text
  const tmp = path.join(dir, `.${named.file}.tmp`)
  fs.writeFileSync(tmp, payload, 'utf8')
  fs.renameSync(tmp, path.join(dir, named.file))
  return named.file
}

function deleteRuleFrom(dir, model) {
  const named = fileNameFor(model)
  if (!named.ok) throw new Error(named.error)
  try {
    fs.unlinkSync(path.join(dir, named.file))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

// ─── 框架 ──────────────────────────────────────────────────────────────────

let pass = 0, fail = 0
function test(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`) }
  catch (e) { fail++; console.log(`  ✗ ${name}`); console.log(`      ${e.message}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prompts-txt-'))

// ─── 文件名校验 ────────────────────────────────────────────────────────────

test('普通模型名通过', () => {
  assert.equal(fileNameFor('qwen2.5-7b').file, 'qwen2.5-7b.txt')
})

test('通配名映射到安全文件名 + 需要 #model 行', () => {
  const r = fileNameFor('qwen2.5-3b-*')
  assert.equal(r.ok, true)
  assert.equal(r.file, 'qwen2.5-3b-_star_.txt')
  assert.equal(r.needsModelLine, true)
})

test('通配规则写入后能被读回原模式', () => {
  writeRuleTo(dir, { model: 'wild-*', prompt: '通配正文' })
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'wild-*')
  assert.ok(r, '应读到 wild-* 规则')
  assert.equal(r.prompt, '通配正文')
  assert.equal(r.mode, 'prepend')
})

test('空名被拒绝', () => {
  assert.equal(fileNameFor('').ok, false)
  assert.equal(fileNameFor('   ').ok, false)
})

test('含路径分隔符被拒绝', () => {
  assert.equal(fileNameFor('a/b').ok, false)
  assert.equal(fileNameFor('a\\b').ok, false)
})

test('含 Windows 非法字符被拒绝（* 除外，它映射为安全名）', () => {
  for (const bad of ['a:b', 'a?b', 'a<b', 'a>b', 'a|b', 'a"b']) {
    assert.equal(fileNameFor(bad).ok, false, `${bad} 应被拒绝`)
  }
  // `*` 是合法的模型通配符，映射到安全文件名
  assert.equal(fileNameFor('a*b').ok, true)
  assert.equal(fileNameFor('a*b').needsModelLine, true)
})

test('点开头被允许（.htaccess 这类）', () => {
  assert.equal(fileNameFor('.hidden').ok, true)
})

test('裸 .. 被拒绝', () => {
  assert.equal(fileNameFor('..').ok, false)
  assert.equal(fileNameFor('.').ok, false)
})

// ─── 零转义（核心卖点） ────────────────────────────────────────────────────

test('多行文本原样存入原样读出', () => {
  const text = '第一行\n第二行\n\n第四行有空格  '
  writeRuleTo(dir, { model: 'multi', mode: 'prepend', prompt: text })
  const doc = readPromptsFrom(dir)
  assert.equal(doc.rules[0].prompt, text)
})

test('引号不需要转义', () => {
  const text = '他说"你好"，然后说"再见"'
  writeRuleTo(dir, { model: 'quotes', prompt: text })
  assert.equal(readPromptsFrom(dir).rules.find(r => r.model === 'quotes').prompt, text)
})

test('反斜杠不需要转义', () => {
  const text = 'C:\\Windows\\System32\\path\\to\\file'
  writeRuleTo(dir, { model: 'backslash', prompt: text })
  assert.equal(readPromptsFrom(dir).rules.find(r => r.model === 'backslash').prompt, text)
})

test('JSON 片段原样保存', () => {
  const text = '{\n  "name": null,\n  "nested": {"a": [1,2]}\n}'
  writeRuleTo(dir, { model: 'jsonish', prompt: text })
  assert.equal(readPromptsFrom(dir).rules.find(r => r.model === 'jsonish').prompt, text)
})

test('中文与 emoji 原样保存', () => {
  const text = '你是助手 😀 说话简短。\n\t制表符也要保留'
  writeRuleTo(dir, { model: 'cjk', prompt: text })
  assert.equal(readPromptsFrom(dir).rules.find(r => r.model === 'cjk').prompt, text)
})

// ─── 模式指令 ──────────────────────────────────────────────────────────────

test('默认 prepend 不写 mode 行', () => {
  writeRuleTo(dir, { model: 'defmode', mode: 'prepend', prompt: '正文' })
  const raw = fs.readFileSync(path.join(dir, 'defmode.txt'), 'utf8')
  assert.equal(raw, '正文')
  assert.equal(readPromptsFrom(dir).rules.find(r => r.model === 'defmode').mode, 'prepend')
})

test('append 写入 #mode 行并正确解析', () => {
  writeRuleTo(dir, { model: 'appmode', mode: 'append', prompt: '正文' })
  const raw = fs.readFileSync(path.join(dir, 'appmode.txt'), 'utf8')
  assert.match(raw, /^#mode: append\n正文$/)
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'appmode')
  assert.equal(r.mode, 'append')
  assert.equal(r.prompt, '正文')
})

test('replace 写入并解析', () => {
  writeRuleTo(dir, { model: 'repmode', mode: 'replace', prompt: '正文' })
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'repmode')
  assert.equal(r.mode, 'replace')
  assert.equal(r.prompt, '正文')
})

test('手写 #mode 带空格也能识别', () => {
  fs.writeFileSync(path.join(dir, 'handwritten.txt'), '#  mode :  append\n正文', 'utf8')
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'handwritten')
  assert.equal(r.mode, 'append')
  assert.equal(r.prompt, '正文')
})

test('#mode 行大小写不敏感', () => {
  fs.writeFileSync(path.join(dir, 'caseins.txt'), '#MODE: REPLACE\n正文', 'utf8')
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'caseins')
  assert.equal(r.mode, 'replace')
})

test('正文里出现的 #mode 不算指令（只在首行生效）', () => {
  const text = '第一行正文\n#mode: append\n第三行'
  writeRuleTo(dir, { model: 'midmode', prompt: text })
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'midmode')
  assert.equal(r.mode, 'prepend')
  assert.equal(r.prompt, text)
})

// ─── 目录语义 ──────────────────────────────────────────────────────────────

test('非 .txt 文件被忽略', () => {
  fs.writeFileSync(path.join(dir, 'notes.md'), '忽略我', 'utf8')
  fs.writeFileSync(path.join(dir, 'off'), '', 'utf8')
  const doc = readPromptsFrom(dir)
  assert.equal(doc.rules.some(r => r.model === 'notes'), false)
  // 清理 off，避免影响后续
  fs.unlinkSync(path.join(dir, 'off'))
})

test('off 文件关闭注入', () => {
  fs.writeFileSync(path.join(dir, 'off'), '', 'utf8')
  assert.equal(readPromptsFrom(dir).enabled, false)
  fs.unlinkSync(path.join(dir, 'off'))
  assert.equal(readPromptsFrom(dir).enabled, true)
})

test('空 txt 文件不产生规则', () => {
  fs.writeFileSync(path.join(dir, 'empty.txt'), '', 'utf8')
  assert.equal(readPromptsFrom(dir).rules.some(r => r.model === 'empty'), false)
})

test('目录不存在时不抛异常', () => {
  const missing = path.join(dir, 'no-such-dir')
  const doc = readPromptsFrom(missing)
  assert.equal(doc.dirMissing, true)
  assert.deepEqual(doc.rules, [])
})

test('删除不存在的规则不报错', () => {
  deleteRuleFrom(dir, 'never-existed')
  assert.ok(true)
})

test('删除后读不到该规则', () => {
  writeRuleTo(dir, { model: 'todelete', prompt: 'x' })
  assert.ok(readPromptsFrom(dir).rules.some(r => r.model === 'todelete'))
  deleteRuleFrom(dir, 'todelete')
  assert.equal(readPromptsFrom(dir).rules.some(r => r.model === 'todelete'), false)
})

test('写入是原子的（不留 .tmp）', () => {
  writeRuleTo(dir, { model: 'atomic', prompt: 'x' })
  assert.equal(fs.existsSync(path.join(dir, '.atomic.txt.tmp')), false)
})

test('覆盖写不会残留旧内容', () => {
  writeRuleTo(dir, { model: 'overwrite', prompt: '很长很长的旧内容'.repeat(100) })
  writeRuleTo(dir, { model: 'overwrite', prompt: '新' })
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'overwrite')
  assert.equal(r.prompt, '新')
})

test('超限内容被拒绝', () => {
  const huge = { model: 'huge', prompt: 'x'.repeat(PROMPTS_MAX_BYTES + 10) }
  assert.throws(() => writeRuleTo(dir, huge), /上限/)
})

test('手写文件能被读到（不经过插件）', () => {
  fs.writeFileSync(path.join(dir, 'manual.txt'), '我手动写的\n第二行', 'utf8')
  const r = readPromptsFrom(dir).rules.find(x => x.model === 'manual')
  assert.equal(r.prompt, '我手动写的\n第二行')
})

fs.rmSync(dir, { recursive: true, force: true })

console.log(`\n  ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
