// Ollama 适配代理 v3 —— 提示词改用纯文本目录，零转义
//
// 职责：
//   1. 转发 11435 -> 11434
//   2. 强制 reasoning_effort:"none"（Qwen3.5 不关思考会返回空 content）
//   3. 按模型注入默认 system prompt（提示词是 .txt 文件，改完存盘即生效）
//
// 配置目录 D:\Ollama\prompts\
//   qwen2.5-7b.txt      → 只对 qwen2.5-7b 生效
//   qwen2.5-3b-*.txt        → 通配，匹配所有 qwen2.5-3b- 开头的模型
//   *.txt                  → 兜底，匹配所有模型
//   文件名就是模型名。文件内容就是提示词正文，不转义、不限格式。
//
// 可选：文件第一行写 `#mode: append` 或 `#mode: replace` 指定注入方式。
// 默认 prepend（我们的在前，DSH 原有 system 在后）。
const http = require('http');
const fs = require('fs');
const path = require('path');

const OLLAMA_PORT = Number(process.env.OLLAMA_PORT || 11434);
const UPSTREAM = { host: '127.0.0.1', port: OLLAMA_PORT };
const LISTEN_PORT = Number(process.env.ADAPTER_PORT || 11435);

const PROMPTS_DIR =
  process.env.OLLAMA_PROMPTS_DIR ||
  path.join(__dirname, 'prompts');

// 全局开关：存在 prompts/off 文件就停用注入
function injectionEnabled() {
  try {
    return !fs.existsSync(path.join(PROMPTS_DIR, 'off'));
  } catch {
    return true;
  }
}

// ─── 提示词加载（按目录 mtime 缓存） ────────────────────────────────────────

let cache = { stamp: '', rules: [] };

/**
 * Windows forbids `*` in file names, so a wildcard rule names its target inside
 * the file with `#model: qwen2.5-3b-*`. A plain file keeps its name as the model.
 */
function readRuleHeader(name, text) {
  const lines = text.split(/\r?\n/);
  let model = name.slice(0, -4);
  let mode = 'prepend';
  let consumed = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const modelMatch = /^#\s*model\s*:\s*(.+)$/i.exec(line);
    const modeMatch = /^#\s*mode\s*:\s*(prepend|append|replace)\s*$/i.exec(line);
    if (modelMatch) {
      model = modelMatch[1].trim();
      consumed = i + 1;
      continue;
    }
    if (modeMatch) {
      mode = modeMatch[1].toLowerCase();
      consumed = i + 1;
      continue;
    }
    break;
  }

  return { model, mode, body: lines.slice(consumed).join('\n') };
}

function loadPrompts() {
  let files;
  try {
    files = fs.readdirSync(PROMPTS_DIR);
  } catch (err) {
    if (cache.stamp !== '__none__') {
      cache = { stamp: '__none__', rules: [] };
      log(`prompts dir unavailable (${err.code || err.message}) — injection disabled`);
    }
    return cache.rules;
  }

  // 用文件名+大小+mtime 拼出指纹，任一变化就重读
  const stampParts = [];
  const contents = [];
  for (const name of files) {
    if (!name.toLowerCase().endsWith('.txt')) continue;
    const full = path.join(PROMPTS_DIR, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue; // 文件在读的过程中被删了，跳过
    }
    if (!st.isFile()) continue;
    stampParts.push(`${name}:${st.size}:${st.mtimeMs}`);
    contents.push({ name, full });
  }

  const stamp = stampParts.sort().join('|');
  if (stamp === cache.stamp) return cache.rules;

  const rules = [];
  for (const { name, full } of contents) {
    let text;
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    if (!text.trim()) continue; // 空文件当作没有规则
    const { model, mode, body } = readRuleHeader(name, text);
    if (!body.trim()) continue;
    rules.push({ model, mode, prompt: body });
  }

  cache = { stamp, rules };
  log(`prompts reloaded: ${rules.length} rule(s) from ${PROMPTS_DIR} [${rules.map(r => r.model).join(', ')}]`);
  return rules;
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(`[ollama-adapter] ${msg}`);
  try {
    fs.appendFileSync(path.join(PROMPTS_DIR, '..', 'ollama-adapter.log'), line + '\n', 'utf8');
  } catch {
    /* 日志失败不能影响请求 */
  }
}

// ─── 注入逻辑 ────────────────────────────────────────────────────────────────

/**
 * 找出该模型适用的提示词规则。精确匹配优先，其次通配，最后兜底 `*`。
 */
function matchRule(rules, model) {
  if (!model) return null;

  const exact = rules.find(r => r.model === model);
  if (exact) return exact;

  // 通配：qwen2.5-3b-* 这种
  for (const r of rules) {
    if (!r.model.includes('*')) continue;
    const pattern = '^' + r.model.split('*').map(escapeRegex).join('.*') + '$';
    if (new RegExp(pattern).test(model)) return r;
  }

  // 兜底：文件名叫 * （即 *.txt）
  return rules.find(r => r.model === '*') || null;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把提示词注入 messages。
 */
function injectPrompt(messages, prompt, mode) {
  if (!Array.isArray(messages) || !messages.length) return messages;

  const sysIndex = messages.findIndex(m => m && m.role === 'system');
  const effectiveMode = mode || 'prepend';

  if (sysIndex === -1) {
    return [{ role: 'system', content: prompt }, ...messages];
  }

  const original = messages[sysIndex];
  const originalText = typeof original.content === 'string' ? original.content : '';

  let merged;
  if (effectiveMode === 'replace') {
    merged = prompt;
  } else if (effectiveMode === 'append') {
    merged = originalText ? `${originalText}\n\n${prompt}` : prompt;
  } else {
    merged = originalText ? `${prompt}\n\n${originalText}` : prompt;
  }

  const out = messages.slice();
  out[sysIndex] = { ...original, content: merged };
  return out;
}

// ─── 服务 ────────────────────────────────────────────────────────────────────

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    let body = Buffer.concat(chunks);
    const url = req.url || '/';

    if (/\/v1\/chat\/completions/.test(url) && body.length) {
      try {
        const j = JSON.parse(body.toString('utf8'));

        // 1. 关闭思考模式（Qwen3.5 不关会返回空 content）
        if (j.reasoning_effort === undefined || j.reasoning_effort !== 'none') {
          j.reasoning_effort = 'none';
        }

        // 2. 注入系统提示词
        let injected = null;
        if (injectionEnabled() && Array.isArray(j.messages)) {
          const rules = loadPrompts();
          const rule = matchRule(rules, j.model);
          if (rule && rule.prompt.trim()) {
            j.messages = injectPrompt(j.messages, rule.prompt, rule.mode);
            injected = rule.model;
          }
        }

        body = Buffer.from(JSON.stringify(j), 'utf8');
        if (injected) res.setHeader('x-prompt-injected', encodeURIComponent(injected));
      } catch (e) {
        // 解析失败就原样转发
      }
    }

    const headers = Object.assign({}, req.headers, {
      host: `${UPSTREAM.host}:${UPSTREAM.port}`,
      'content-length': body.length,
    });
    delete headers['x-prompt-injected'];

    const up = http.request(
      { host: UPSTREAM.host, port: UPSTREAM.port, path: url, method: req.method, headers },
      upRes => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      }
    );

    up.on('error', err => {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `upstream error: ${err.message}` }));
    });

    up.end(body);
  });
});

server.listen(LISTEN_PORT, '127.0.0.1', () => {
  log(`ollama-adapter v3 listening on 127.0.0.1:${LISTEN_PORT} -> ${UPSTREAM.host}:${UPSTREAM.port}`);
  log(`prompts dir: ${PROMPTS_DIR}`);
  loadPrompts();
});
