/**
 * Host half of the Ollama console bundle.
 *
 * Serves three routes the Client half calls:
 *   GET  /ollama-console/status  -> health of both ports + loaded models
 *   POST /ollama-console/start   -> runs the keep-alive script in OLLAMA_HOME (idempotent)
 *   POST /ollama-console/stop    -> kills ollama.exe and the adapter node process
 *
 * Every route answers JSON. Ports are probed with node:net so status never
 * depends on the Ollama API being healthy.
 */
import net from 'node:net'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The bundle needs the HTTP carrier to publish its routes. */
export const inject = ['webServer']

const OLLAMA_PORT = Number(process.env.OLLAMA_PORT) || 11434
const ADAPTER_PORT = Number(process.env.OLLAMA_ADAPTER_PORT) || 11435

/**
 * Root directory of the local Ollama installation. Set OLLAMA_HOME to point
 * somewhere else; the default matches the portable-zip layout used here.
 */
const OLLAMA_HOME = process.env.OLLAMA_HOME || 'D:\\Ollama'
const OLLAMA_EXE = path.join(OLLAMA_HOME, 'ollama.exe')
const ENSURE_SCRIPT = path.join(OLLAMA_HOME, 'ensure-running.ps1')
const ADAPTER_SCRIPT = path.join(OLLAMA_HOME, 'ollama-adapter.js')

/**
 * The adapter reads a directory of plain .txt files, so the editor edits the SAME
 * files. Text is stored verbatim — no JSON escaping, which is what kept corrupting
 * the old prompts.json.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ADAPTER_DIR = path.join(path.dirname(ADAPTER_SCRIPT), 'prompts')

function pickPromptsDir() {
  if (process.env.OLLAMA_PROMPTS_DIR) return process.env.OLLAMA_PROMPTS_DIR
  try {
    if (fs.existsSync(path.dirname(ADAPTER_SCRIPT))) return ADAPTER_DIR
  } catch {
    /* fall through to the packaged copy */
  }
  return path.join(HERE, 'prompts')
}

const PROMPTS_DIR = pickPromptsDir()

/** Upper bound so a runaway paste cannot wedge the UI. */
const PROMPTS_MAX_BYTES = 256 * 1024

/** Host-side tracing; the Web plugin's console shows these lines. */
function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`
  console.log(`[ollama-console] ${message}`)
  // A file trail survives a closed terminal and proves whether a request arrived.
  try {
    fs.appendFileSync(path.join(path.dirname(PROMPTS_DIR), 'ollama-console.log'), line + '\n', 'utf8')
  } catch {
    /* logging must never break a request */
  }
}

const PORT_TIMEOUT_MS = 700
const HTTP_TIMEOUT_MS = 1500

/** Resolve true when something accepts TCP on the port. */
function probePort(port) {
  return new Promise(resolve => {
    const socket = new net.Socket()
    let settled = false
    const done = value => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(PORT_TIMEOUT_MS)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
    socket.connect(port, '127.0.0.1')
  })
}

/** Ask the Ollama API which models are resident and how much VRAM they hold. */
async function readPs() {
  try {
    const response = await fetch(`http://127.0.0.1:${OLLAMA_PORT}/api/ps`, {
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
    if (!response.ok) return { models: [], error: `HTTP ${response.status}` }
    const body = await response.json()
    const models = Array.isArray(body?.models) ? body.models : []
    return {
      models: models.map(model => ({
        name: model.name ?? model.model ?? 'unknown',
        size: model.size ?? 0,
        sizeVram: model.size_vram ?? 0,
        processor: typeof model.processor === 'string' ? model.processor : '',
        context: model.context_length ?? model.num_ctx ?? 0,
      })),
    }
  } catch (error) {
    return { models: [], error: error instanceof Error ? error.message : String(error) }
  }
}

/** Ask NVIDIA for used and total VRAM in MiB; returns null when unavailable. */
async function readGpu() {
  return new Promise(resolve => {
    let out = ''
    let child
    try {
      child = spawn('nvidia-smi', ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], {
        windowsHide: true,
      })
    } catch {
      resolve(null)
      return
    }
    const timer = setTimeout(() => {
      child.kill()
      resolve(null)
    }, HTTP_TIMEOUT_MS)
    child.stdout.on('data', chunk => {
      out += chunk.toString()
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', () => {
      clearTimeout(timer)
      const first = out.split(/\r?\n/).find(line => line.trim())
      if (!first) return resolve(null)
      const parts = first.split(',').map(part => Number(part.trim()))
      if (parts.length < 2 || parts.some(Number.isNaN)) return resolve(null)
      resolve({ usedMiB: parts[0], totalMiB: parts[1] })
    })
  })
}

/** Run the idempotent keep-alive script and collect its console output. */
function runEnsureScript() {
  return new Promise(resolve => {
    const chunks = []
    let child
    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ENSURE_SCRIPT],
        { windowsHide: true },
      )
    } catch (error) {
      resolve({ ok: false, output: error instanceof Error ? error.message : String(error) })
      return
    }
    const timer = setTimeout(() => child.kill(), 45_000)
    child.stdout.on('data', chunk => chunks.push(chunk.toString()))
    child.stderr.on('data', chunk => chunks.push(chunk.toString()))
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ ok: false, output: error.message })
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ ok: code === 0, output: chunks.join('').trim() || `exit ${code}` })
    })
  })
}

/**
 * Start ONLY the adapter, never Ollama.
 *
 * The two services are deliberately not started together. DSH needs the adapter
 * up at boot so its `ollama` provider has a reachable upstream; whether Ollama
 * itself is running is the user's call, and starting it silently would load a
 * multi-gigabyte model onto the GPU without being asked.
 *
 * Resolves to { started: boolean, reason?: string } instead of throwing: a
 * failure here must not stop the plugin from loading.
 */
function startAdapterOnly() {
  return new Promise(resolve => {
    if (!fs.existsSync(ADAPTER_SCRIPT)) {
      resolve({ started: false, reason: `missing ${ADAPTER_SCRIPT}` })
      return
    }

    probePort(ADAPTER_PORT).then(alreadyUp => {
      if (alreadyUp) {
        resolve({ started: false, reason: 'already running' })
        return
      }

      let child
      try {
        // The adapter needs to know where Ollama lives and which port to bind;
        // inherited from this process so OLLAMA_HOME / port overrides flow down.
        child = spawn(process.execPath, [ADAPTER_SCRIPT], {
          windowsHide: true,
          detached: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            OLLAMA_PORT: String(OLLAMA_PORT),
            ADAPTER_PORT: String(ADAPTER_PORT),
          },
        })
      } catch (error) {
        resolve({ started: false, reason: error instanceof Error ? error.message : String(error) })
        return
      }

      child.on('error', error => resolve({ started: false, reason: error.message }))
      // Detach so the adapter outlives a DSH restart; it is stopped explicitly.
      child.unref()

      // Give it a moment to bind, then confirm rather than assume.
      let tries = 0
      const tick = () => {
        probePort(ADAPTER_PORT).then(up => {
          if (up) {
            log(`adapter autostart: listening on ${ADAPTER_PORT}`)
            resolve({ started: true })
            return
          }
          if (++tries >= 20) {
            log(`adapter autostart: did not bind port ${ADAPTER_PORT}`)
            resolve({ started: false, reason: 'bind timeout' })
            return
          }
          setTimeout(tick, 250)
        })
      }
      setTimeout(tick, 250)
    })
  })
}

/** Stop the Ollama server and the adapter, leaving unrelated node processes alone. */
function stopServices() {
  return new Promise(resolve => {
    const script = [
      'Get-Process ollama -ErrorAction SilentlyContinue | Stop-Process -Force',
      `Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*${ADAPTER_SCRIPT.replace(/\\/g, '\\\\')}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      'Write-Output "stopped"',
    ].join('; ')
    const chunks = []
    let child
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
        windowsHide: true,
      })
    } catch (error) {
      resolve({ ok: false, output: error instanceof Error ? error.message : String(error) })
      return
    }
    const timer = setTimeout(() => child.kill(), 20_000)
    child.stdout.on('data', chunk => chunks.push(chunk.toString()))
    child.stderr.on('data', chunk => chunks.push(chunk.toString()))
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ ok: false, output: error.message })
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ ok: code === 0, output: chunks.join('').trim() || `exit ${code}` })
    })
  })
}

/** Read the whole request body as JSON, tolerating an empty body. */
async function readJsonBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

// ─── prompt store (plain-text directory) ────────────────────────────────────
//
// One file per model: <model>.txt. The file body IS the prompt, verbatim.
// It is always prepended as a system message; the host's own system prompt stays.

const DEFAULT_PROMPTS = { enabled: true, rules: [] }

/**
 * Windows forbids `*` in file names, so a wildcard rule names its target inside
 * the file with `#model: llama3-*`. A plain file keeps its name as the model.
 */
function parseRuleFile(name, text) {
  const lines = text.split(/\r?\n/)
  let model = name.slice(0, -4)
  let consumed = 0

  // One directive line at the top: #model: <pattern>
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    const modelMatch = /^#\s*model\s*:\s*(.+)$/i.exec(line)
    if (modelMatch) {
      model = modelMatch[1].trim()
      consumed = i + 1
      continue
    }
    break
  }

  const body = lines.slice(consumed).join('\n')
  return { model, prompt: body }
}

/** Turn a rule's model name into a safe file name, or explain why it cannot. */
function fileNameFor(model) {
  const name = String(model || '').trim()
  if (!name) return { ok: false, error: '模型名不能为空' }
  // `*` cannot be a file name on Windows; such a rule lives in a named file
  // that carries `#model:` on its first line.
  const isPattern = name.includes('*')
  const safePart = isPattern ? name.replace(/\*/g, '_star_') : name
  if (/[\\/:?"<>|\x00-\x1f]/.test(safePart)) {
    return { ok: false, error: `模型名「${name}」含有不能用作文件名的字符 (\\ / : ? " < > |)` }
  }
  if (safePart === '.' || safePart === '..') {
    return { ok: false, error: `模型名「${name}」不可用` }
  }
  return { ok: true, file: `${safePart}.txt`, needsModelLine: isPattern }
}

/** Read the directory into one document. Never throws. */
function readPrompts() {
  let files
  try {
    files = fs.readdirSync(PROMPTS_DIR)
  } catch (error) {
    if (error.code === 'ENOENT') return { ...DEFAULT_PROMPTS, dirMissing: true }
    return { ...DEFAULT_PROMPTS, error: `读取目录失败: ${error.message}` }
  }

  const rules = []
  const errors = []
  for (const name of files) {
    if (!name.toLowerCase().endsWith('.txt')) continue
    const full = path.join(PROMPTS_DIR, name)
    let text
    try {
      text = fs.readFileSync(full, 'utf8')
    } catch (error) {
      errors.push(`${name}: ${error.message}`)
      continue
    }
    if (!text.trim()) continue
    const parsed = parseRuleFile(name, text)
    if (!parsed.prompt.trim()) continue
    rules.push({
      id: parsed.model,
      model: parsed.model,
      label: '',
      prompt: parsed.prompt,
      file: name,
    })
  }

  const doc = { enabled: !fs.existsSync(path.join(PROMPTS_DIR, 'off')), rules }
  if (errors.length) doc.error = `部分文件读取失败: ${errors.join('; ')}`
  return doc
}

/** Write one rule to its .txt file. Prompt text goes in verbatim — no escaping. */
function writeRule(rule) {
  const named = fileNameFor(rule.model)
  if (!named.ok) throw new Error(named.error)

  const text = rule.prompt || ''
  if (Buffer.byteLength(text, 'utf8') > PROMPTS_MAX_BYTES) {
    throw new Error(`「${rule.model}」的提示词超过 ${Math.round(PROMPTS_MAX_BYTES / 1024)} KB 上限`)
  }

  fs.mkdirSync(PROMPTS_DIR, { recursive: true })

  const header = []
  if (named.needsModelLine) header.push(`#model: ${rule.model.trim()}`)
  const payload = header.length ? `${header.join('\n')}\n${text}` : text

  const target = path.join(PROMPTS_DIR, named.file)
  const tmp = path.join(PROMPTS_DIR, `.${named.file}.tmp`)
  fs.writeFileSync(tmp, payload, 'utf8')
  fs.renameSync(tmp, target)
  return named.file
}

/** Remove a model's file. Missing file is not an error. */
function deleteRule(model) {
  const named = fileNameFor(model)
  if (!named.ok) throw new Error(named.error)
  try {
    fs.unlinkSync(path.join(PROMPTS_DIR, named.file))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

/** Flip the global switch by creating or removing the `off` marker. */
function setEnabled(enabled) {
  fs.mkdirSync(PROMPTS_DIR, { recursive: true })
  const marker = path.join(PROMPTS_DIR, 'off')
  if (enabled) {
    try { fs.unlinkSync(marker) } catch { /* already enabled */ }
  } else {
    fs.writeFileSync(marker, '', 'utf8')
  }
}

/** Open a path in the OS default handler (Notepad for .txt, Explorer for a dir). */
function openExternal(target, reveal) {
  return new Promise(resolve => {
    let args
    if (reveal) {
      args = ['/select,', target]
    } else {
      args = [target]
    }
    let child
    try {
      child = spawn('explorer.exe', args, { detached: true, stdio: 'ignore', windowsHide: true })
    } catch (error) {
      resolve({ ok: false, output: error.message })
      return
    }
    // explorer often exits non-zero even on success, so trust spawn over exit code.
    child.on('error', error => resolve({ ok: false, output: error.message }))
    child.unref()
    setTimeout(() => resolve({ ok: true, output: `opened ${target}` }), 300)
  })
}

/** Open a .txt with the user's default text editor, falling back to notepad. */
function openInEditor(target) {
  return new Promise(resolve => {
    let child
    try {
      // `cmd /c start` honours the file association without blocking the host.
      child = spawn('cmd.exe', ['/c', 'start', '', target], {
        detached: true, stdio: 'ignore', windowsHide: true,
      })
    } catch (error) {
      resolve({ ok: false, output: error.message })
      return
    }
    child.on('error', error => resolve({ ok: false, output: error.message }))
    child.unref()
    setTimeout(() => resolve({ ok: true, output: `opened ${target}` }), 300)
  })
}

/** Health of the adapter process, read from its listening socket. */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(body)
}

/**
 * The webServer registry keys uniqueness on (kind, path) and ignores `method`,
 * so a route cannot say which verb it wants. Each handler checks its own and
 * answers 405 for anything else. Returns true when the caller should continue.
 */
function requireMethod(request, response, expected) {
  const actual = (request.method || 'GET').toUpperCase()
  if (actual === expected) return true
  // Not every response double implements setHeader; absence must not mask the 405.
  if (typeof response.setHeader === 'function') response.setHeader('allow', expected)
  sendJson(response, 405, { ok: false, error: `需要 ${expected}，收到 ${actual}` })
  return false
}

export function apply(ctx) {
  ctx.effect(() => {
    // Boot-time: bring the adapter up so DSH's ollama provider is never pointing
    // at a dead port. Ollama itself stays untouched — a missing model is reported
    // as a red light, not silently fixed by loading gigabytes onto the GPU.
    // Fire-and-forget: plugin registration must not wait on a child process.
    void startAdapterOnly()

    const disposeStatus = ctx.webServer.register({
      kind: 'exact',
      path: '/ollama-console/status',
      handler: async (request, response) => {
        if (!requireMethod(request, response, 'GET')) return
        try {
          const [ollamaUp, adapterUp, ps, gpu] = await Promise.all([
            probePort(OLLAMA_PORT),
            probePort(ADAPTER_PORT),
            readPs(),
            readGpu(),
          ])
          sendJson(response, 200, {
            ollama: { port: OLLAMA_PORT, up: ollamaUp },
            adapter: { port: ADAPTER_PORT, up: adapterUp },
            models: ps.models,
            modelsError: ps.error ?? null,
            gpu,
            checkedAt: Date.now(),
          })
        } catch (error) {
          sendJson(response, 500, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    })

    const disposeStart = ctx.webServer.register({
      kind: 'exact',
      path: '/ollama-console/start',
      handler: async (request, response) => {
        if (!requireMethod(request, response, 'POST')) return
        // Fire-and-forget: the script takes seconds and the panel already polls
        // /status, so waiting here only risks a stalled fetch with no upside.
        // Log the outcome for anyone reading the file trail.
        void runEnsureScript().then(result => {
          log(`start -> ${result.ok ? 'ok' : 'failed'}: ${result.output.replace(/\s+/g, ' ').slice(0, 200)}`)
        })
        sendJson(response, 202, { ok: true, accepted: 'start', note: '已在后台执行，稍后看状态' })
      },
    })

    const disposeStop = ctx.webServer.register({
      kind: 'exact',
      path: '/ollama-console/stop',
      handler: async (request, response) => {
        if (!requireMethod(request, response, 'POST')) return
        await readJsonBody(request)
        // Fire-and-forget for the same reason as /start: polling reports the
        // result, so the request does not need to wait for the kill to land.
        void stopServices().then(result => {
          log(`stop -> ${result.ok ? 'ok' : 'failed'}: ${result.output.replace(/\s+/g, ' ').slice(0, 200)}`)
        })
        sendJson(response, 202, { ok: true, accepted: 'stop', note: '已在后台执行，稍后看状态' })
      },
    })

    // One route serves both verbs: the webServer registry keys uniqueness on
    // (kind, path) and ignores `method`, so registering GET and POST separately
    // throws "duplicate exact route". Dispatch inside the handler instead.
    const disposePrompts = ctx.webServer.register({
      kind: 'exact',
      path: '/ollama-console/prompts',
      handler: async (request, response) => {
        const verb = (request.method || 'GET').toUpperCase()

        if (verb === 'GET') {
          const url = new URL(request.url || '/', 'http://127.0.0.1')
          // ?debug=1 proves which directory this process actually reads.
          if (url.searchParams.get('debug') === '1') {
            let listing = null
            try {
              listing = fs.readdirSync(PROMPTS_DIR).map(name => {
                try {
                  const st = fs.statSync(path.join(PROMPTS_DIR, name))
                  return { name, size: st.size, mtime: st.mtimeMs }
                } catch {
                  return { name, error: 'stat failed' }
                }
              })
            } catch (error) {
              listing = { error: error.code || error.message }
            }
            sendJson(response, 200, {
              dir: PROMPTS_DIR,
              exists: fs.existsSync(PROMPTS_DIR),
              listing,
              cwd: process.cwd(),
              pid: process.pid,
              doc: readPrompts(),
            })
            return
          }
          sendJson(response, 200, { ...readPrompts(), dir: PROMPTS_DIR })
          return
        }

        if (verb !== 'POST') {
          sendJson(response, 405, { ok: false, error: `不支持的 method: ${verb}` })
          return
        }

        const body = await readJsonBody(request)
        const action = body && typeof body.action === 'string' ? body.action : 'save'
        log(`POST /prompts action=${action} model=${body?.model ?? ''}`)
        try {
          if (action === 'delete') {
            deleteRule(body.model)
          } else if (action === 'toggle') {
            setEnabled(body.enabled !== false)
          } else {
            const file = writeRule(body)
            log(`wrote ${file}`)
          }
          const after = readPrompts()
          sendJson(response, 200, { ok: true, ...after, dir: PROMPTS_DIR })
        } catch (error) {
          log(`POST /prompts failed: ${error.message}`)
          sendJson(response, 400, { ok: false, error: error.message })
        }
      },
    })

    // Open a rule's .txt in the OS editor, or reveal the prompts folder.
    const disposeOpenPrompts = ctx.webServer.register({
      kind: 'exact',
      path: '/ollama-console/open',
      handler: async (request, response) => {
        if (!requireMethod(request, response, 'POST')) return
        const body = await readJsonBody(request)
        try {
          if (body && body.target === 'dir') {
            fs.mkdirSync(PROMPTS_DIR, { recursive: true })
            const result = await openExternal(PROMPTS_DIR, false)
            log(`open dir ${PROMPTS_DIR}: ${result.output}`)
            sendJson(response, result.ok ? 200 : 500, result)
            return
          }
          // Prefer an explicit file name: a wildcard rule lives in an arbitrary
          // .txt, so deriving the name from the model would miss it.
          let target = null
          if (body && typeof body.file === 'string' && body.file) {
            const base = path.basename(body.file)
            if (!base.toLowerCase().endsWith('.txt') || base.includes('..')) {
              sendJson(response, 400, { ok: false, error: `文件名不合法: ${body.file}` })
              return
            }
            target = path.join(PROMPTS_DIR, base)
          } else {
            const named = fileNameFor(body && body.model)
            if (!named.ok) {
              sendJson(response, 400, { ok: false, error: named.error })
              return
            }
            target = path.join(PROMPTS_DIR, named.file)
          }
          if (!fs.existsSync(target)) {
            sendJson(response, 404, { ok: false, error: `${path.basename(target)} 不存在` })
            return
          }
          const result = await openInEditor(target)
          log(`open ${target}: ${result.output}`)
          sendJson(response, result.ok ? 200 : 500, { ...result, file: target })
        } catch (error) {
          sendJson(response, 500, { ok: false, error: error.message })
        }
      },
    })

    return () => {
      disposeStatus()
      disposeStart()
      disposeStop()
      disposePrompts()
      disposeOpenPrompts()
    }
  })
}
