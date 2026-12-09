window.__ModuleLoader__.load({
  id: '@local/ollama-console',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const API = '/ollama-console'

    // Shown in the panel footer so a stale browser bundle is obvious at a glance.
    const BUILD = 'v8-async-2026-12-05'

    // The footer button and the overlay panel live in two different slots, so
    // they cannot share React state. This tiny bus is the whole coupling.
    const openers = new Set()
    function requestOpen() {
      for (const fn of openers) fn()
    }

    const styles = {
      overlay: {
        position: 'fixed', inset: 0, zIndex: 900,
        background: 'rgba(0,0,0,0.34)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      },
      card: {
        width: 430, maxWidth: 'calc(100vw - 32px)',
        background: 'var(--dsw-surface, #1f2430)',
        color: 'var(--dsw-text, #e8ecf3)',
        borderRadius: 12, padding: 18,
        border: '1px solid var(--dsw-border, rgba(255,255,255,0.12))',
        boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
        fontSize: 13, lineHeight: 1.5,
      },
      header: {
        display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', marginBottom: 14,
      },
      title: { fontSize: 15, fontWeight: 600 },
      close: {
        border: 'none', background: 'transparent', color: 'inherit',
        fontSize: 18, cursor: 'pointer', padding: '0 4px', opacity: 0.6, lineHeight: 1,
      },
      row: {
        display: 'flex', justifyContent: 'space-between',
        alignItems: 'baseline', gap: 12, padding: '5px 0',
      },
      label: { opacity: 0.65 },
      pill: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 },
      dot: (on) => ({
        width: 7, height: 7, borderRadius: '50%', flex: '0 0 auto',
        background: on ? '#3ecf8e' : '#e5534b',
        boxShadow: on ? '0 0 6px rgba(62,207,142,0.7)' : 'none',
      }),
      section: {
        marginTop: 12, paddingTop: 10,
        borderTop: '1px solid var(--dsw-border, rgba(255,255,255,0.1))',
      },
      actions: { display: 'flex', gap: 8, marginTop: 16 },
      btn: (primary) => ({
        padding: '7px 14px', borderRadius: 7, cursor: 'pointer',
        fontSize: 13, fontWeight: 500, flex: primary ? '1 1 auto' : '0 0 auto',
        border: '1px solid var(--dsw-border, rgba(255,255,255,0.18))',
        background: primary ? '#247bbf' : 'transparent',
        color: primary ? '#fff' : 'inherit',
      }),
      mono: { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 12 },
      log: {
        marginTop: 10, padding: 8, borderRadius: 6, maxHeight: 120,
        overflowY: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        background: 'var(--dsw-surface-sunken, rgba(0,0,0,0.28))',
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: 11,
        opacity: 0.85,
      },
      footBtn: {
        display: 'flex', alignItems: 'center', gap: 6,
        padding: '6px 10px', border: 'none', borderRadius: 6,
        background: 'transparent', color: 'inherit',
        cursor: 'pointer', fontSize: 12,
      },
      tabs: {
        display: 'flex', gap: 4, marginBottom: 12,
        borderBottom: '1px solid var(--dsw-border, rgba(255,255,255,0.1))',
        paddingBottom: 8,
      },
      tab: (active) => ({
        padding: '5px 12px', borderRadius: 6, cursor: 'pointer',
        fontSize: 12, fontWeight: active ? 600 : 400,
        border: '1px solid transparent',
        background: active ? 'rgba(36,123,191,0.18)' : 'transparent',
        color: 'inherit', opacity: active ? 1 : 0.65,
      }),
      field: { marginBottom: 10 },
      fieldLabel: { opacity: 0.6, fontSize: 11, marginBottom: 4, display: 'block' },
      input: {
        width: '100%', boxSizing: 'border-box',
        padding: '6px 8px', borderRadius: 6,
        border: '1px solid var(--dsw-border, rgba(255,255,255,0.18))',
        background: 'var(--dsw-surface-sunken, rgba(0,0,0,0.28))',
        color: 'inherit', fontSize: 12,
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
      },
      textarea: {
        width: '100%', boxSizing: 'border-box',
        padding: '8px', borderRadius: 6, minHeight: 180, resize: 'vertical',
        border: '1px solid var(--dsw-border, rgba(255,255,255,0.18))',
        background: 'var(--dsw-surface-sunken, rgba(0,0,0,0.28))',
        color: 'inherit', fontSize: 12, lineHeight: 1.55,
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
      },
      select: {
        width: '100%', boxSizing: 'border-box',
        padding: '6px 8px', borderRadius: 6,
        border: '1px solid var(--dsw-border, rgba(255,255,255,0.18))',
        background: 'var(--dsw-surface-sunken, rgba(0,0,0,0.28))',
        color: 'inherit', fontSize: 12,
      },
      hint: { opacity: 0.5, fontSize: 11, marginTop: 4 },
      saved: { color: '#3ecf8e', fontSize: 11 },
      errorText: { color: '#e5534b', fontSize: 11, marginTop: 4, wordBreak: 'break-word' },
      ruleRow: {
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '6px 8px', borderRadius: 6, marginBottom: 4,
        background: 'var(--dsw-surface-sunken, rgba(0,0,0,0.18))',
      },
      smallBtn: {
        padding: '3px 8px', borderRadius: 5, cursor: 'pointer', fontSize: 11,
        border: '1px solid var(--dsw-border, rgba(255,255,255,0.18))',
        background: 'transparent', color: 'inherit',
      },
    }

    function fmtMiB(value) {
      if (typeof value !== 'number') return '—'
      return `${value.toLocaleString()} MiB`
    }

    function fmtSize(bytes) {
      if (!bytes) return ''
      return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
    }

    /** Parse a JSON route response, surfacing HTTP failures as a readable error. */
    async function readJson(response, what) {
      const text = await response.text()
      if (!response.ok) {
        // The host returns plain `unauthorized` / `not found` for non-JSON failures.
        let detail = text.trim()
        try {
          const parsed = JSON.parse(text)
          if (parsed && typeof parsed.error === 'string') detail = parsed.error
        } catch {
          /* keep the raw text */
        }
        throw new Error(`${what}失败 (HTTP ${response.status})${detail ? ': ' + detail.slice(0, 200) : ''}`)
      }
      try {
        return JSON.parse(text)
      } catch {
        throw new Error(`${what}失败: 服务器返回的不是 JSON`)
      }
    }

    /**
     * fetch with a deadline. Without one a stalled request leaves the panel
     * stuck on "启动中…" until the browser gives up minutes later, which reads
     * as a hang rather than an error.
     */
    async function fetchTimed(url, options = {}, timeoutMs = 15000) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        return await fetch(url, { ...options, signal: controller.signal })
      } catch (error) {
        if (error && error.name === 'AbortError') {
          throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`)
        }
        throw new Error(error && error.message ? error.message : '网络请求失败')
      } finally {
        clearTimeout(timer)
      }
    }

    async function fetchStatus() {
      const response = await fetchTimed(`${API}/status`, { cache: 'no-store' }, 10000)
      return readJson(response, '读取状态')
    }

    async function fetchPrompts() {
      const response = await fetchTimed(`${API}/prompts`, { cache: 'no-store' }, 10000)
      return readJson(response, '读取提示词')
    }

    /**
     * One rule per request. The host writes <model>.txt verbatim, so prompt text
     * never goes through JSON escaping on disk.
     */
    async function postPrompts(payload) {
      const response = await fetchTimed(`${API}/prompts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }, 15000)
      return readJson(response, '保存提示词')
    }

    async function savePrompts(rule) {
      return postPrompts({ action: 'save', model: rule.model, prompt: rule.prompt })
    }

    async function deletePrompts(model) {
      return postPrompts({ action: 'delete', model })
    }

    async function togglePrompts(enabled) {
      return postPrompts({ action: 'toggle', enabled })
    }

    /** Ask the host to open a rule's .txt in the OS editor (or reveal the folder). */
    async function openPrompts(model, file) {
      const response = await fetchTimed(`${API}/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(file ? { file } : model ? { model } : { target: 'dir' }),
      }, 15000)
      return readJson(response, '打开文件')
    }

    /**
     * Prompt tab: read-only preview plus an "open in editor" entry per rule.
     *
     * Editing happens in the OS text editor against the .txt file itself. That
     * removes the whole class of bugs this panel had (stale draft, empty overwrite,
     * LOST content, JSON escaping) — the file is the single source of truth.
     */
    function PromptsTab({ onNotice }) {
      const [doc, setDoc] = useState(null)
      const [selected, setSelected] = useState('')
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        return () => {
          // NOT setting mounted.current = false: StrictMode's mount -> unmount
          // -> mount leaves it false, which then swallows every later
          // setError/setBusy and strands the editor buttons on "打开中…".
        }
      }, [])

      const load = useCallback(async (keepSelection = true) => {
        try {
          const data = await fetchPrompts()
          if (!mounted.current) return
          setDoc(data)
          setError(data.error || '')
          const rules = data.rules || []
          setSelected(prev => {
            if (keepSelection && rules.some(r => r.model === prev)) return prev
            return rules.length ? rules[0].model : ''
          })
        } catch (e) {
          if (mounted.current) setError(e instanceof Error ? e.message : String(e))
        }
      }, [])

      useEffect(() => { load(false) }, [load])

      // Refresh whenever the tab regains focus: the user just edited a file.
      useEffect(() => {
        const onFocus = () => { load(true) }
        window.addEventListener('focus', onFocus)
        return () => window.removeEventListener('focus', onFocus)
      }, [load])

      const openFile = useCallback(async (model, file) => {
        const key = file || model || 'dir'
        setBusy(`open:${key}`)
        setError('')
        setNotice('')
        try {
          const result = await openPrompts(model, file)
          if (!mounted.current) return
          setNotice(file
            ? `已用编辑器打开 ${file} — 改完保存，回来点「刷新」`
            : '已打开提示词目录')
          if (onNotice) onNotice(result.output || '')
        } catch (e) {
          if (mounted.current) setError(e instanceof Error ? e.message : String(e))
        } finally {
          setBusy('')
        }
      }, [onNotice])

      const toggleEnabled = useCallback(async () => {
        if (!doc) return
        setBusy('toggle')
        setError('')
        try {
          const result = await togglePrompts(!doc.enabled)
          if (!mounted.current) return
          setDoc(result)
          setNotice(`注入已${result.enabled ? '启用' : '停用'}`)
        } catch (e) {
          if (mounted.current) setError(e instanceof Error ? e.message : String(e))
        } finally {
          setBusy('')
        }
      }, [doc])

      if (!doc) {
        return h('div', { style: { opacity: 0.6, fontSize: 12, padding: '10px 0' } }, '加载中…')
      }

      const rules = doc.rules || []
      const current = rules.find(r => r.model === selected) || null
      const text = current ? (current.prompt || '') : ''
      const PREVIEW_CHARS = 1500
      const preview = text.length > PREVIEW_CHARS
        ? text.slice(0, PREVIEW_CHARS) + `\n\n… 后面还有 ${text.length - PREVIEW_CHARS} 字，用编辑器打开看全文`
        : text

      return h('div', null,
        // ── 顶部按钮 ────────────────────────────────────────────────────
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            style: { ...styles.smallBtn, color: doc.enabled ? '#3ecf8e' : '#e5534b' },
            disabled: Boolean(busy), onClick: toggleEnabled,
            title: '总开关：关闭后所有模型都不注入',
          }, `注入${doc.enabled ? '已启用' : '已停用'}`),
          h('span', { style: { flex: '1 1 auto' } }),
          h('button', {
            type: 'button', style: styles.smallBtn,
            disabled: Boolean(busy), onClick: () => openFile(null),
          }, busy === 'open:dir' ? '打开中…' : '打开目录'),
          h('button', {
            type: 'button', style: styles.smallBtn,
            disabled: Boolean(busy), onClick: () => load(true),
          }, '刷新'),
        ),

        // ── 规则列表 ────────────────────────────────────────────────────
        rules.length === 0
          ? h('div', { style: { opacity: 0.55, fontSize: 12, padding: '10px 0', lineHeight: 1.7 } },
              '目录里还没有 .txt 文件。',
              h('br'),
              `在 ${doc.dir || 'D:\\Ollama\\prompts'} 新建一个 <模型名>.txt，内容就是提示词。`)
          : h('div', { style: { marginBottom: 12 } }, rules.map(r =>
              h('div', {
                key: r.model,
                onClick: () => { setSelected(r.model); setNotice(''); setError('') },
                style: {
                  ...styles.ruleRow,
                  cursor: 'pointer',
                  outline: r.model === selected ? '1px solid rgba(36,123,191,0.85)' : 'none',
                },
              },
                h('span', { style: { ...styles.mono, flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis' } }, r.model),
                h('span', { style: { opacity: 0.5, fontSize: 11, flex: '0 0 auto' } },
                  `${(r.prompt || '').length} 字`),
                h('button', {
                  type: 'button',
                  style: { ...styles.smallBtn, flex: '0 0 auto' },
                  disabled: Boolean(busy),
                  onClick: e => { e.stopPropagation(); openFile(r.model, r.file) },
                }, busy === `open:${r.model}` ? '打开中…' : '编辑'),
              ))),

        // ── 预览 ────────────────────────────────────────────────────────
        current
          ? h('div', null,
              h('div', {
                style: {
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '6px 8px', borderRadius: 6, marginBottom: 10,
                  background: 'var(--dsw-surface-sunken, rgba(0,0,0,0.18))',
                },
              },
                h('span', { style: { ...styles.label, flex: '0 0 auto' } }, '注入位置'),
                h('span', { style: { ...styles.hint, flex: '1 1 auto', marginTop: 0, opacity: 0.55 } },
                  '固定：我们的提示词在前，DSH 原有 system 在后'),
              ),

              h('div', { style: styles.field },
                h('span', { style: styles.fieldLabel },
                  `${current.model} — 预览（只读，共 ${text.length} 字）`),
                h('textarea', {
                  style: { ...styles.textarea, minHeight: 240, opacity: 0.92 },
                  value: preview,
                  readOnly: true,
                  onFocus: e => e.target.select(),
                }),
              ),

              h('div', { style: { ...styles.hint, lineHeight: 1.8 } },
                '正文就在文件里，点下面的「编辑文件」打开它。'),

              h('div', { style: { ...styles.actions, marginTop: 10 } },
                h('button', {
                  type: 'button', style: styles.btn(true),
                  disabled: Boolean(busy),
                  onClick: () => openFile(current.model, current.file),
                }, busy === `open:${current.file}` ? '打开中…' : '编辑文件'),
                h('button', {
                  type: 'button', style: styles.btn(false),
                  disabled: Boolean(busy),
                  onClick: () => load(true),
                }, '刷新'),
              ),
            )
          : h('div', { style: { opacity: 0.6, fontSize: 12, padding: '8px 0' } },
              '选中一条规则查看预览。'),

        error ? h('div', { style: styles.errorText }, error) : null,
        notice ? h('div', { style: { ...styles.saved, marginTop: 8 } }, notice) : null,

        h('div', { style: { ...styles.hint, marginTop: 12 } },
          doc.dir ? `${doc.dir} · ${rules.length} 条规则 · ${BUILD}` : BUILD),
      )
    }


    /** Footer trigger: a status dot plus a label, polling gently for the dot. */
    function FooterButton() {
      const [ollamaUp, setOllamaUp] = useState(false)
      useEffect(() => {
        let alive = true
        const tick = async () => {
          try {
            const data = await fetchStatus()
            // Tracks Ollama only. The adapter is auto-started by DSH at boot, so
            // folding it in here would keep this dot green while the one service
            // the user actually has to start by hand is down.
            if (alive) setOllamaUp(Boolean(data?.ollama?.up))
          } catch {
            if (alive) setOllamaUp(false)
          }
        }
        tick()
        const timer = setInterval(tick, 15000)
        return () => { alive = false; clearInterval(timer) }
      }, [])
      return h('button', {
        type: 'button',
        title: ollamaUp ? 'Ollama 运行中 — 打开控制台' : 'Ollama 已停止 — 打开控制台',
        onClick: requestOpen,
        style: styles.footBtn,
      },
        h('span', { style: styles.dot(ollamaUp) }),
        h('span', null, 'Ollama'),
      )
    }

    /** Overlay panel: health, VRAM, resident models, prompt injection, controls. */
    function Panel() {
      const [open, setOpen] = useState(false)
      const [tab, setTab] = useState('status')
      const [status, setStatus] = useState(null)
      const [busy, setBusy] = useState('')
      const [log, setLog] = useState('')
      const [notice, setNotice] = useState('')
      const mounted = useRef(true)
      const polling = useRef(false)

      useEffect(() => {
        mounted.current = true
        const register = () => setOpen(true)
        openers.add(register)
        return () => {
          openers.delete(register)
          // Do NOT set mounted.current = false here. Under StrictMode React runs
          // mount -> unmount -> mount, and the unmount cleanup would leave it
          // false forever, silently blocking every setStatus/setLog afterwards.
        }
      }, [])

      const refresh = useCallback(async () => {
        // Skip if the previous poll is still in flight; otherwise a slow host
        // stacks requests every 5 s and they all resolve out of order.
        if (polling.current) return
        polling.current = true
        try {
          const data = await fetchStatus()
          if (mounted.current) setStatus(data)
        } catch (error) {
          if (mounted.current) setStatus({ error: String(error && error.message ? error.message : error) })
        } finally {
          polling.current = false
        }
      }, [])

      // Poll only while open: a closed panel costs nothing.
      useEffect(() => {
        if (!open) return undefined
        refresh()
        const timer = setInterval(refresh, 5000)
        return () => clearInterval(timer)
      }, [open, refresh])

      const act = useCallback(async (verb) => {
        console.log(`[ollama-console] act(${verb}) build=${BUILD}`)
        // These commands are fire-and-forget: the host returns 202 immediately
        // and runs the script in the background. The panel's own poll reports
        // the real state, so the button must never wait on the outcome.
        setBusy(verb)
        setLog(`已发送 ${verb}，状态会自动更新…`)
        try {
          const response = await fetchTimed(`${API}/${verb}`, { method: 'POST' }, 15000)
          console.log(`[ollama-console] act(${verb}) -> HTTP ${response.status}`)
          // Drain the body so the connection is released, but don't depend on it.
          response.json().catch(() => null)
        } catch (error) {
          console.error(`[ollama-console] act(${verb}) failed:`, error)
          setLog(`发送失败：${error && error.message ? error.message : error}`)
        } finally {
          setBusy('')
        }
        // Kick a status read shortly after so the UI reflects the change.
        setTimeout(() => { void refresh() }, 1500)
      }, [refresh])

      if (!open) return null

      const ollamaUp = Boolean(status?.ollama?.up)
      const adapterUp = Boolean(status?.adapter?.up)
      // Stop is enabled while *either* service runs — unrelated to what the dots
      // above report, which track each service on its own.
      const anyUp = ollamaUp || adapterUp
      const gpu = status?.gpu
      const models = Array.isArray(status?.models) ? status.models : []

      return h('div', { style: styles.overlay, onClick: () => setOpen(false) },
        h('div', { style: { ...styles.card, width: 560 }, onClick: e => e.stopPropagation() },
          h('div', { style: styles.header },
            h('span', { style: styles.title }, 'Ollama 本地模型控制台'),
            h('button', {
              type: 'button', style: styles.close,
              onClick: () => setOpen(false), title: '关闭',
            }, '\u00d7'),
          ),

          h('div', { style: styles.tabs },
            h('button', {
              type: 'button', style: styles.tab(tab === 'status'),
              onClick: () => setTab('status'),
            }, '状态'),
            h('button', {
              type: 'button', style: styles.tab(tab === 'prompts'),
              onClick: () => { setTab('prompts'); setNotice('') },
            }, '默认提示词'),
          ),

          tab === 'prompts'
            ? h(PromptsTab, { onNotice: setNotice })
            : h('div', null,

          h('div', { style: styles.row },
            h('span', { style: styles.label }, 'Ollama 服务 (11434)'),
            h('span', { style: styles.pill },
              h('span', { style: styles.dot(ollamaUp) }),
              h('span', null, ollamaUp ? '运行中' : '已停止'),
            ),
          ),
          h('div', { style: styles.row },
            h('span', { style: styles.label }, '适配代理 (11435)'),
            h('span', { style: styles.pill },
              // Monitored for real, same as Ollama: a red light here means the
              // adapter really is down. It is auto-started at DSH boot, so red
              // should be rare — but "should be green" is not "report green".
              h('span', { style: styles.dot(adapterUp) }),
              h('span', null, adapterUp ? '运行中' : '已停止'),
            ),
          ),
          gpu
            ? h('div', { style: styles.row },
                h('span', { style: styles.label }, '显存'),
                h('span', { style: styles.mono },
                  `${fmtMiB(gpu.usedMiB)} / ${fmtMiB(gpu.totalMiB)}`),
              )
            : null,

          h('div', { style: styles.section },
            h('div', { style: { ...styles.label, marginBottom: 6 } }, '已加载模型'),
            models.length === 0
              ? h('div', { style: { opacity: 0.5, fontSize: 12 } },
                  '无（模型空闲 30 分钟后自动卸载）')
              : models.map(model => h('div', { key: model.name, style: styles.row },
                  h('span', { style: styles.mono }, model.name),
                  h('span', { style: { ...styles.mono, opacity: 0.7 } },
                    [
                      model.processor || null,
                      model.context ? `${model.context} ctx` : null,
                      fmtSize(model.sizeVram || model.size) || null,
                    ].filter(Boolean).join(' · ')),
                )),
          ),

          log ? h('div', { style: styles.log }, log) : null,

          h('div', { style: styles.actions },
            h('button', {
              type: 'button', style: styles.btn(true),
              disabled: Boolean(busy), onClick: () => act('start'),
            }, busy === 'start' ? '启动中…' : '启动'),
            h('button', {
              type: 'button', style: styles.btn(false),
              disabled: Boolean(busy) || !anyUp, onClick: () => act('stop'),
            }, busy === 'stop' ? '停止中…' : '停止'),
            h('button', {
              type: 'button', style: styles.btn(false),
              disabled: Boolean(busy), onClick: refresh,
            }, '刷新'),
          ),
            ),

          notice ? h('div', { style: { ...styles.saved, marginTop: 8 } }, notice) : null,
          h('div', {
            style: { ...styles.mono, marginTop: 8, opacity: 0.35, fontSize: 11, textAlign: 'right' },
          }, BUILD),
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'ollama-console-toggle',
          order: 20,
        }, FooterButton))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'ollama-console-panel',
          order: 900,
        }, Panel))
      },
    }
  },
})
