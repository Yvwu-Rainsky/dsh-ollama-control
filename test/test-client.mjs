// 真正执行 client.js 的工厂函数，验证模块可求值、组件可渲染。
// 用一个极简的 React 桩（createElement 直接产出树）。
// 运行: node test-client.mjs
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'

const source = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'client.js'), 'utf8')

// ─── React 桩 ──────────────────────────────────────────────────────────────

let hookIndex = 0
let hookStore = []
let effects = []

const React = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat().filter(c => c != null && c !== false) }
  },
  useState(initial) {
    const i = hookIndex++
    if (!(i in hookStore)) hookStore[i] = typeof initial === 'function' ? initial() : initial
    const set = v => {
      hookStore[i] = typeof v === 'function' ? v(hookStore[i]) : v
    }
    return [hookStore[i], set]
  },
  useEffect(fn) { effects.push(fn) },
  useCallback(fn) { hookIndex++; return fn },
  useRef(v) { hookIndex++; return { current: v } },
}

// ─── 加载模块 ──────────────────────────────────────────────────────────────

let captured = null
const fakeWindow = {
  __ModuleLoader__: {
    load(def) { captured = def },
  },
}

const factory = new Function('window', 'require', source + '\nreturn window.__captured')
fakeWindow.__captured = null

// 直接执行文件体，它会调用 window.__ModuleLoader__.load
new Function('window', 'require', source)(fakeWindow, name => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

assert.ok(captured, '模块应当注册自己')
assert.equal(captured.id, '@local/ollama-console')

const mod = captured.factory(new Function('name', `if (name === 'react') return arguments[0]`) && (() => React))
assert.ok(mod, 'factory 应返回模块对象')
assert.ok(Array.isArray(mod.inject), 'inject 应是数组')
assert.ok(typeof mod.apply === 'function', 'apply 应是函数')

let pass = 0, fail = 0
function test(name, fn) {
  try { fn(); pass++; console.log(`  ✓ ${name}`) }
  catch (e) { fail++; console.log(`  ✗ ${name}`); console.log(`      ${e.message}`) }
}

// ─── apply 注册槽位 ────────────────────────────────────────────────────────

const registered = []
const ctx = {
  slots: {
    inject(name, fn) { fn() },
    register(meta, Component) { registered.push({ meta, Component }) },
  },
}

test('apply 不抛异常', () => {
  mod.apply(ctx)
})

test('注册了两个槽位', () => {
  assert.equal(registered.length, 2, registered.map(r => r.meta.name).join(', '))
})

test('注册了 footer 按钮和 overlay 面板', () => {
  const names = registered.map(r => r.meta.name)
  assert.ok(names.includes('sidebar.footer.action'))
  assert.ok(names.includes('shell.overlay'))
})

test('两个槽位都提供了组件', () => {
  for (const r of registered) {
    assert.equal(typeof r.Component, 'function', `${r.meta.name} 缺少组件`)
  }
})

// ─── 渲染 FooterButton ─────────────────────────────────────────────────────

test('FooterButton 能渲染', () => {
  hookIndex = 0; hookStore = []; effects = []
  const Footer = registered.find(r => r.meta.name === 'sidebar.footer.action').Component
  const tree = Footer({ wide: true })
  assert.ok(tree, '应返回树')
  assert.equal(tree.type, 'button')
  // 跑一遍 effect（会发 fetch），不做断言，只要不抛
  for (const fn of effects) {
    try { const out = fn(); if (out && typeof out.then === 'function') out.catch(() => {}) } catch { /* 网络无关 */ }
  }
})

// ─── 渲染 Panel ────────────────────────────────────────────────────────────

test('Panel 关闭时返回 null', () => {
  hookIndex = 0; hookStore = []; effects = []
  const Panel = registered.find(r => r.meta.name === 'shell.overlay').Component
  const tree = Panel({})
  assert.equal(tree, null, '未打开时应返回 null')
})

test('Panel 打开后渲染出标题与两个标签', () => {
  hookIndex = 0
  // hook 0 is `open` — seed it true so the early `if (!open) return null` passes.
  hookStore = [true]
  effects = []
  const Panel = registered.find(r => r.meta.name === 'shell.overlay').Component
  const tree = Panel({})
  assert.ok(tree, '打开后应有树')
  const json = JSON.stringify(tree, (k, v) => (typeof v === 'function' ? '[fn]' : v))
  assert.match(json, /Ollama 本地模型控制台/)
  assert.match(json, /状态/)
  assert.match(json, /默认提示词/)
})

// ─── 验证源码里的关键契约 ──────────────────────────────────────────────────

test('只读预览：textarea 带 readOnly', () => {
  assert.match(source, /readOnly:\s*true/)
})

test('有「编辑」按钮调用 openFile（带文件名）', () => {
  assert.match(source, /openFile\(r\.model, r\.file\)/)
})

test('有「打开目录」入口', () => {
  assert.match(source, /openFile\(null\)/)
})

test('注入方式只读展示，不再有下拉框', () => {
  assert.match(source, /注入方式/)
  assert.ok(!/setPromptsMode/.test(source), '不应再有 setPromptsMode')
  assert.ok(!/changeMode/.test(source), '不应再有 changeMode')
})

test('提示用户注入方式写在文件第一行', () => {
  assert.match(source, /#mode: append/)
})

test('切回窗口时自动刷新', () => {
  assert.match(source, /addEventListener\('focus'/)
})

test('版本号包含 BUILD 常量', () => {
  assert.match(source, /const BUILD = 'v6-allext-/)
})

test('预览有长度上限，不会渲染 33KB', () => {
  assert.match(source, /PREVIEW_CHARS/)
})

console.log(`\n  ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
