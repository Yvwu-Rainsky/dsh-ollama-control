#Requires -Version 5.1
<#
    部署 Ollama 提示词注入代理（v3，纯文本目录版）

    提示词是 <OllamaHome>\prompts\ 下的 .txt 文件，文件名即模型名。
    改完存盘即生效，不需要重启任何东西。

    参数：
        -OllamaHome    Ollama 根目录，默认取环境变量 OLLAMA_HOME，否则 D:\Ollama
        -AdapterPort   提示词代理监听端口，默认 11435
        -OllamaPort    上游 Ollama 端口，默认 11434
        -DryRun        只检查，不改动

    用法：
        powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
        powershell.exe ... -File .\install.ps1 -OllamaHome 'C:\Ollama'
        powershell.exe ... -File .\install.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [string]$OllamaHome,
    [int]$AdapterPort = 11435,
    [int]$OllamaPort = 11434
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$here       = $PSScriptRoot
$srcAdapter = Join-Path $here 'ollama-adapter.v3.cjs'

# 路径优先级：参数 > 环境变量 > 默认值
if (-not $OllamaHome) {
    if ($env:OLLAMA_HOME) { $OllamaHome = $env:OLLAMA_HOME }
    else                  { $OllamaHome = 'D:\Ollama' }
}
if ($env:OLLAMA_PORT)         { $OllamaPort  = [int]$env:OLLAMA_PORT }
if ($env:OLLAMA_ADAPTER_PORT) { $AdapterPort = [int]$env:OLLAMA_ADAPTER_PORT }

$dstDir     = $OllamaHome
$dstAdapter = Join-Path $dstDir 'ollama-adapter.js'
$dstPrompts = Join-Path $dstDir 'prompts'

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
function Say($msg, $color = 'Gray') { Write-Host $msg -ForegroundColor $color }

Say ""
Say "  Ollama 提示词注入代理 v3" 'Cyan'
Say "  ─────────────────────────" 'DarkGray'
Say "  源    $srcAdapter"
Say "  →     $dstAdapter"
Say "  提示词目录  $dstPrompts"
Say ""

if (-not (Test-Path $srcAdapter)) { throw "找不到 $srcAdapter" }
if (-not (Test-Path $dstDir))     { throw "找不到 $dstDir" }

try {
    $probe = Join-Path $dstDir ".write-probe-$stamp"
    Set-Content -Path $probe -Value 'x' -Encoding ASCII
    Remove-Item $probe -Force
} catch {
    throw "$dstDir 不可写：$($_.Exception.Message)"
}

if ($DryRun) { Say "  [DryRun] 检查通过，未改动。" 'Yellow'; exit 0 }

# 备份旧代理
if (Test-Path $dstAdapter) {
    $bak = "$dstAdapter.bak-$stamp"
    Copy-Item $dstAdapter $bak -Force
    Say "  备份    $bak" 'DarkGray'
}

Copy-Item $srcAdapter $dstAdapter -Force
Say "  安装    $dstAdapter" 'Green'

# 提示词目录
if (-not (Test-Path $dstPrompts)) {
    New-Item -ItemType Directory -Path $dstPrompts -Force | Out-Null
    Say "  创建    $dstPrompts" 'Green'
} else {
    Say "  保留    $dstPrompts（已有 $(@(Get-ChildItem $dstPrompts -Filter *.txt).Count) 个提示词文件）" 'DarkGray'
}

# 迁移旧 JSON 配置（若存在）
$oldJson = Join-Path $dstDir 'prompts.json'
if (Test-Path $oldJson) {
    try {
        $j = Get-Content $oldJson -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($rule in @($j.rules)) {
            if (-not $rule.model -or -not $rule.prompt) { continue }
            $safe = ($rule.model -replace '\*', '_star_')
            $target = Join-Path $dstPrompts "$safe.txt"
            if (Test-Path $target) { continue }
            $content = if ($rule.mode -and $rule.mode -ne 'prepend') {
                "#mode: $($rule.mode)`n$($rule.prompt)"
            } else { $rule.prompt }
            [System.IO.File]::WriteAllText($target, $content, [System.Text.UTF8Encoding]::new($false))
            Say "  迁移    $safe.txt" 'Green'
        }
        $oldJson | Rename-Item -NewName "prompts.json.migrated-$stamp" -Force
        Say "  归档    prompts.json → prompts.json.migrated-$stamp" 'DarkGray'
    } catch {
        Say "  跳过迁移旧 JSON（解析失败：$($_.Exception.Message)）" 'Yellow'
    }
}

# 重启代理
Say ""
Say "  重启适配代理…" 'Cyan'
$conn = Get-NetTCPConnection -LocalPort $AdapterPort -State Listen -ErrorAction SilentlyContinue
if ($conn) {
    foreach ($procId in ($conn.OwningProcess | Select-Object -Unique)) {
        try {
            $proc = Get-Process -Id $procId -ErrorAction Stop
            Say "  停止    PID $procId ($($proc.ProcessName))" 'DarkGray'
            Stop-Process -Id $procId -Force
        } catch {
            Say "  跳过    PID $procId（$($_.Exception.Message)）" 'Yellow'
        }
    }
    Start-Sleep -Seconds 2
}

# node 查找顺序：环境变量 > DSH 自带 > PATH
$node = $env:OLLAMA_NODE
if (-not $node) {
    $dshNode = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
    if (Test-Path $dshNode) { $node = $dshNode }
}
if (-not $node -or -not (Test-Path $node)) { $node = 'node' }

Remove-Item (Join-Path $dstDir 'adapter.err.log') -ErrorAction SilentlyContinue

# 端口通过环境变量传给代理：代理读 ADAPTER_PORT / OLLAMA_PORT，
# 而 cmd.exe 拉起的子进程只继承进程环境，所以要在启动前设好。
$env:ADAPTER_PORT = "$AdapterPort"
$env:OLLAMA_PORT  = "$OllamaPort"

$cmd = "/c start `"ollama-adapter`" /b `"$node`" `"$dstAdapter`" > `"$dstDir\adapter.log`" 2> `"$dstDir\adapter.err.log`""
Start-Process -FilePath 'cmd.exe' -ArgumentList $cmd -WindowStyle Hidden
Start-Sleep -Seconds 3

# 清理，避免污染后续命令
Remove-Item Env:\ADAPTER_PORT -ErrorAction SilentlyContinue
Remove-Item Env:\OLLAMA_PORT  -ErrorAction SilentlyContinue

# 验证
Say ""
Say "  验证" 'Cyan'
$ok = $false
for ($i = 0; $i -lt 10; $i++) {
    if (Get-NetTCPConnection -LocalPort $AdapterPort -State Listen -ErrorAction SilentlyContinue) { $ok = $true; break }
    Start-Sleep -Milliseconds 700
}

if (-not $ok) {
    Say "  ✗ $AdapterPort 未监听，查看 $dstDir\adapter.err.log" 'Red'
    Get-Content (Join-Path $dstDir 'adapter.err.log') -ErrorAction SilentlyContinue | Select-Object -Last 10 | ForEach-Object { Say "    $_" 'DarkGray' }
    exit 1
}
Say "  ✓ $AdapterPort 已监听" 'Green'

# 取一个真实存在的模型做连通性验证；没有模型就跳过
$probeModel = $null
try {
    $tags = Invoke-RestMethod "http://127.0.0.1:$OllamaPort/api/tags" -TimeoutSec 5
    $probeModel = ($tags.models | Select-Object -First 1).name
} catch { }

if (-not $probeModel) {
    Say "  · 跳过连通性验证（上游没有可用模型，先 ollama pull 一个）" 'Yellow'
} else {
    try {
        $body = @{
            model = $probeModel
            messages = @(@{ role = 'user'; content = 'ping' })
            stream = $false
            max_tokens = 10
        } | ConvertTo-Json -Depth 6 -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
        $resp = Invoke-WebRequest "http://127.0.0.1:$AdapterPort/v1/chat/completions" -Method Post `
            -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 120 -UseBasicParsing
        $injected = $resp.Headers['x-prompt-injected']
        if ($injected) {
            Say "  ✓ 注入生效（$( [System.Uri]::UnescapeDataString($injected) )）" 'Green'
        } else {
            Say "  · 请求通过，但未注入（$probeModel 没有匹配规则，或已关闭）" 'Yellow'
        }
    } catch {
        Say "  · 连通性验证跳过：$($_.Exception.Message)" 'Yellow'
    }
}

Say ""
Say "  完成。提示词目录：$dstPrompts" 'Green'
Say "  直接编辑里面的 .txt 文件，保存即生效，无需重启。" 'DarkGray'
Say ""
