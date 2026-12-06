<#
.SYNOPSIS
    上传 HarmonyOS .app 到 AppGallery Connect 并提交审核（Publishing API）。

.DESCRIPTION
    前置条件：
      - 已用 -p product=release 打出发布签名包（harmony/build/outputs/release/*.app）
      - 环境变量已设置：AGC_CLIENT_ID、AGC_CLIENT_SECRET、AGC_APP_ID
      - API 客户端角色需包含「运营」（查询/传包）与「APP 管理员」或「管理员」（提交审核）

    流程：
      token -> 申请上传地址 -> PUT 上传 -> 绑定软件包 -> 轮询编译与版本号 -> 提交审核 -> 读回核对

.EXAMPLE
    # 只做鉴权与文件检查，不上传
    .\publish-agc.ps1 -AppPath ..\harmony\build\outputs\release\harmony-release-signed.app -DryRun

    # 上传但不提交审核
    .\publish-agc.ps1 -AppPath ... -SkipSubmit

    # 上传并提交（跳过交互确认，用于 CI）
    .\publish-agc.ps1 -AppPath ... -Remark "测试路径：..." -Yes

.NOTES
    已踩过的坑（勿改）：
      1. 编译状态接口的参数名是 pkgIds（不是 packageId）
      2. 审核备注只能放 query 参数 remark（放 body 会被静默丢弃），长度 10~300
      3. 连续提交审核需间隔 2 分钟以上
      4. PowerShell 5 的 Get-Content -Raw 会带 PS 属性，必须用 [IO.File]::ReadAllText
      5. PS5 的 Invoke-RestMethod 会把 UTF-8 中文响应当 Latin-1 解码，读回中文一律走 curl + UTF8
      6. 上传地址有效期约 5 分钟，取到后要立即 PUT
      7. 编译状态 successStatus 实测会从 1 变 0，判成功应以 app-info 的 versionCode 为准
#>
param(
    [Parameter(Mandatory = $true)][string]$AppPath,
    [string]$Remark = '',
    [switch]$SkipSubmit,
    [switch]$DryRun,
    [switch]$Yes
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Base = 'https://connect-api.cloud.huawei.com'

function Info($msg) { Write-Host "[INFO] $msg" -ForegroundColor Cyan }
function Warn($msg) { Write-Host "[WARN] $msg" -ForegroundColor Yellow }
function Fail($msg) { Write-Host "[FAIL] $msg" -ForegroundColor Red; exit 1 }

# ---------- 0. 前置检查 ----------
$ClientId = $env:AGC_CLIENT_ID
$ClientSecret = $env:AGC_CLIENT_SECRET
$AppId = $env:AGC_APP_ID
if (-not $ClientId -or -not $ClientSecret -or -not $AppId) {
    Fail '请先设置环境变量 AGC_CLIENT_ID / AGC_CLIENT_SECRET / AGC_APP_ID（不要写入仓库）'
}
if (-not (Test-Path $AppPath)) { Fail "找不到安装包：$AppPath" }
$AppPath = (Resolve-Path $AppPath).Path
$fi = Get-Item $AppPath
if ($fi.Extension -ne '.app') { Fail "需要 .app 上架包（当前是 $($fi.Extension)）：先用 assembleApp -p product=release 构建" }

# 读取工程内版本号，用于校验上传结果
$appJsonPath = Join-Path $PSScriptRoot '..\harmony\AppScope\app.json5'
$verName = ''
$verCode = ''
if (Test-Path $appJsonPath) {
    $t = [IO.File]::ReadAllText($appJsonPath, [Text.Encoding]::UTF8)
    $verName = [regex]::Match($t, '"versionName"\s*:\s*"([^"]+)"').Groups[1].Value
    $verCode = [regex]::Match($t, '"versionCode"\s*:\s*(\d+)').Groups[1].Value
}
Info "package=$($fi.Name) size=$($fi.Length) localVersion=$verName ($verCode)"

# ---------- 1. 获取 token ----------
$tokenBody = @{ grant_type = 'client_credentials'; client_id = $ClientId; client_secret = $ClientSecret } | ConvertTo-Json -Compress
try {
    $tok = Invoke-RestMethod -Method Post -Uri "$Base/api/oauth2/v1/token" -ContentType 'application/json' -Body $tokenBody
} catch {
    Fail "获取 token 失败：$($_.Exception.Message)"
}
if (-not $tok.access_token) { Fail '获取 token 失败：响应中没有 access_token' }
$Headers = @{ client_id = $ClientId; Authorization = "Bearer $($tok.access_token)" }
Info "token 获取成功"

# 读回应用信息（curl + UTF8，规避 PS5 中文乱码）
function Get-AppInfo {
    $tmp = Join-Path $env:TEMP 'fw-agc-appinfo.json'
    & curl.exe -s --noproxy '*' -o $tmp -H "client_id: $ClientId" -H "Authorization: $($script:Headers.Authorization)" "$Base/api/publish/v2/app-info?appId=$AppId"
    if (-not (Test-Path $tmp)) { Fail '查询应用信息失败（无响应）' }
    $json = [IO.File]::ReadAllText($tmp, [Text.Encoding]::UTF8)
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    return ($json | ConvertFrom-Json)
}

$info = Get-AppInfo
if (-not $info.ret -or $info.ret.code -ne 0) { Fail "查询应用信息失败：$($info | ConvertTo-Json -Compress -Depth 4)" }
Info "线上：$($info.appInfo.onShelfVersionNumber) ($($info.appInfo.onShelfVersionCode)) | 草稿：$($info.appInfo.versionNumber) ($($info.appInfo.versionCode)) | releaseState=$($info.appInfo.releaseState)"

if ($DryRun) { Info 'DryRun：鉴权与文件检查通过，未做任何上传或提交'; exit 0 }

# ---------- 2. 申请上传地址 ----------
$sha = (Get-FileHash $AppPath -Algorithm SHA256).Hash.ToLower()
$q = "appId=$AppId&fileName=$([uri]::EscapeDataString($fi.Name))&sha256=$sha&contentLength=$($fi.Length)"
try {
    $urlResp = Invoke-RestMethod -Uri "$Base/api/publish/v2/upload-url/for-obs?$q" -Headers $Headers
} catch {
    Fail "申请上传地址失败：$($_.Exception.Message)"
}
if ($urlResp.ret.code -ne 0) { Fail "申请上传地址失败：$($urlResp.ret.msg)" }
$u = $urlResp.urlInfo
Info "objectId=$($u.objectId)"

# ---------- 3. 上传文件（地址 5 分钟内有效，立即执行） ----------
$putArgs = @('-s', '--noproxy', '*', '-X', 'PUT', '-w', '%{http_code}', '-o', 'NUL')
foreach ($k in @('Authorization', 'x-amz-content-sha256', 'x-amz-date', 'Content-Type')) {
    if ($u.headers.$k) { $putArgs += @('-H', "$k`: $($u.headers.$k)") }
}
$putArgs += @('--data-binary', "@$AppPath", $u.url)
$httpCode = & curl.exe @putArgs
if ("$httpCode" -ne '200') { Fail "上传失败，HTTP $httpCode" }
Info '上传成功'

# ---------- 4. 绑定软件包 ----------
$bindBody = @{ fileName = $fi.Name; objectId = $u.objectId } | ConvertTo-Json -Compress
try {
    $bind = Invoke-RestMethod -Method Put -Uri "$Base/api/publish/v3/app-package-info?appId=$AppId" -Headers $Headers -ContentType 'application/json' -Body $bindBody
} catch {
    Fail "绑定软件包失败：$($_.Exception.Message)"
}
if ($bind.ret.code -ne 0) { Fail "绑定软件包失败：$($bind.ret.msg)" }
$pkgId = $bind.packageId
Info "packageId=$pkgId"

# ---------- 5. 等待编译完成并校验版本号 ----------
$deadline = (Get-Date).AddMinutes(10)
$ready = $false
while ((Get-Date) -lt $deadline) {
    $st = Invoke-RestMethod -Uri "$Base/api/publish/v3/package/compile/status?appId=$AppId&pkgIds=$pkgId" -Headers $Headers
    $flag = $null
    if ($st.pkgStateList -and $st.pkgStateList.Count -gt 0) { $flag = $st.pkgStateList[0].successStatus }
    $ai = Get-AppInfo
    $curCode = "$($ai.appInfo.versionCode)"
    Info "compile=$flag draftVersion=$($ai.appInfo.versionNumber) ($curCode)"
    if ($verCode -and $curCode -eq $verCode) { $ready = $true; break }
    Start-Sleep -Seconds 15
}
if (-not $ready) { Fail '等待编译超时：草稿版本号未更新为本地版本，请到 AGC 控制台检查' }
Info "包已生效：$($ai.appInfo.versionNumber) ($($ai.appInfo.versionCode))，releaseState=$($ai.appInfo.releaseState)"

# ---------- 6. 提交审核 ----------
if ($SkipSubmit) { Info 'SkipSubmit：已上传并绑定，未提交审核'; exit 0 }

if ($Remark -and ($Remark.Length -lt 10 -or $Remark.Length -gt 300)) {
    Warn "审核备注长度 $($Remark.Length)，要求 10~300，可能被拒绝"
}
if (-not $Yes) {
    Write-Host "即将提交 $verName ($verCode) 审核，继续请回车/y，取消输入 n：" -ForegroundColor Yellow
    $ans = Read-Host
    if ($ans -notmatch '^[yY]') { Info '已取消'; exit 0 }
}

$remarkEnc = [uri]::EscapeDataString($Remark)
try {
    $submit = Invoke-RestMethod -Method Post -Uri "$Base/api/publish/v2/app-submit?appId=$AppId&remark=$remarkEnc" -Headers $Headers -ContentType 'application/json' -Body '{}'
} catch {
    Fail "提交审核失败：$($_.Exception.Message)"
}
if ($submit.ret.code -ne 0) { Fail "提交审核失败：$($submit.ret.msg)" }
Info '提交审核成功'

# ---------- 7. 读回核对 ----------
Start-Sleep -Seconds 8
$final = Get-AppInfo
$state = $final.appInfo.releaseState
$remarkLen = 0
if ($final.appInfo.appRemark) { $remarkLen = $final.appInfo.appRemark.Length }
Info "releaseState=$state（12 预审中 / 5 升级审核中 / 0 已上架 / 8 不通过）"
Info "version=$($final.appInfo.versionNumber) ($($final.appInfo.versionCode)) remarkLength=$remarkLen"
Info '完成。审核结果可用 app-info 的 auditOpinion 字段查看。'
