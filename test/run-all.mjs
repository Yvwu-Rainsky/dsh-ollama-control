// 依次跑 test/ 下的所有测试文件。
// 各文件自带 test() 计数与输出，这里只负责串起来并汇总退出码。
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

const dir = import.meta.dirname
const files = readdirSync(dir)
  .filter(n => n.startsWith('test-') && n.endsWith('.mjs'))
  .sort()

let totalPass = 0
let totalFail = 0
const failed = []

for (const name of files) {
  const r = spawnSync(process.execPath, [path.join(dir, name)], {
    encoding: 'utf8',
    cwd: path.resolve(dir, '..'),
  })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const m = out.match(/(\d+) passed, (\d+) failed/)
  if (m) {
    const p = Number(m[1])
    const f = Number(m[2])
    totalPass += p
    totalFail += f
    console.log(`  ${f === 0 ? '✓' : '✗'} ${name.padEnd(22)} ${String(p).padStart(3)} passed, ${f} failed`)
    if (f > 0) failed.push(name)
  } else {
    console.log(`  ? ${name.padEnd(22)} 无结果输出（exit ${r.status}）`)
    failed.push(name)
  }
}

console.log('')
console.log(`  合计 ${totalPass} passed, ${totalFail} failed`)
process.exit(totalFail === 0 && failed.length === 0 ? 0 : 1)
