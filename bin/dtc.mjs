#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }

const help = `dsh-termcode (dtc, dtu-oc) ${pkg.version}
用法：dtc [--cwd 目录] [-s DSH会话ID] [--attach 端口或地址]
      dtc setup [--reinstall]  手动下载并安装终端运行环境（重装前备份）
  --cwd                工作目录（默认当前目录）
  -s, --session        原始 DSH 会话 ID，也兼容 ses_session-…
  --attach             端口或 http://127.0.0.1:端口（默认 3080）
  -h, --help           显示帮助
  -v, --version        显示版本
通过 DSH_TUI_TOKEN 或隐藏提示输入启动链接或 Token，请勿放在命令行中。`

class CliError extends Error {}

export function parseOptions(args) {
  let values
  try {
    values = parseArgs({ args, options: {
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      cwd: { type: 'string' }, session: { type: 'string', short: 's' },
      attach: { type: 'string', default: '3080' },
    } }).values
  } catch {
    // parseArgs errors may echo a mistakenly supplied credential.
    throw new CliError('参数无效，请运行 dtc --help 查看用法。')
  }
  if (values.help) return { print: help }
  if (values.version) return { print: pkg.version }
  const port = /^(?:http:\/\/127\.0\.0\.1:)?([0-9]{1,5})$/.exec(values.attach)?.[1]
  if (!port || +port < 1 || +port > 65535) throw new CliError('--attach 只接受 1–65535 的端口或 http://127.0.0.1:端口。')
  const cwd = resolve(values.cwd ?? '.')
  if (values.cwd === '' || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new CliError('--cwd 需要一个已存在的目录。')
  const argv = ['--base', `http://127.0.0.1:${Number(port)}`, '--cwd', cwd]
  if (values.session !== undefined) {
    const id = values.session.replace(/^ses_(?=session-)/, '')
    if (!id || /[\s/?#&=]/.test(id)) throw new CliError('请提供原始 DSH 会话 ID。')
    argv.push('--session', `ses_${id}`)
  }
  return { argv }
}

export function tokenFrom(input) {
  let token = input.trim()
  if (token.includes('://')) {
    try {
      const url = new URL(token)
      const fragment = new URLSearchParams(url.hash.slice(1))
      token = url.searchParams.get('token') ?? fragment.get('token') ?? ''
    } catch {
      token = ''
    }
  }
  if (!token || /[\s\0]/.test(token)) throw new CliError('需要有效的 DSH 启动链接或 Token。')
  return token
}

export async function promptToken(input = process.stdin, output = process.stderr) {
  if (!input.isTTY) throw new CliError('无交互终端，请通过 DSH_TUI_TOKEN 提供认证。')
  const silent = new Writable({ write(_chunk, _encoding, done) { done() } })
  const rl = createInterface({ input, output: silent, terminal: true, historySize: 0 })
  try {
    output.write('粘贴 DSH 启动链接或 Token（不回显）: ')
    return await new Promise((resolve, reject) => {
      rl.once('line', resolve)
      rl.once('SIGINT', () => rl.close())
      rl.once('close', () => reject(new CliError('已取消认证。')))
      rl.once('error', reject)
    })
  } finally {
    rl.close()
    output.write('\n')
  }
}

const local = path => fileURLToPath(new URL(`../${path}`, import.meta.url))

function checkRuntime() {
  try {
    accessSync(local('native-tools/bun'), constants.X_OK)
    accessSync(local('native-tools/opencode'), constants.X_OK)
    accessSync(local('native/packages/cli/src/index.ts'), constants.R_OK)
    accessSync(local('native/packages/cli/node_modules/@opentui/solid/scripts/preload.js'), constants.R_OK)
  } catch {
    throw new CliError('终端运行环境尚未安装或不完整，请先手动运行 dtc setup。')
  }
}

async function main(args) {
  delete process.env.DSH_TOKEN
  const supplied = process.env.DSH_TUI_TOKEN
  delete process.env.DSH_TUI_TOKEN
  if (args[0] === 'setup') {
    if (args.length > 2 || (args.length === 2 && args[1] !== '--reinstall')) throw new CliError('用法：dtc setup [--reinstall]')
    const result = spawnSync('bash', [local('native-tools/setup.sh'), ...args.slice(1)], { stdio: 'inherit' })
    if (result.error) throw new CliError('无法运行安装脚本，请检查 bash 是否可用。')
    process.exitCode = result.status ?? 1
    return
  }
  const { print, argv } = parseOptions(args)
  if (print) return console.log(print)
  checkRuntime()
  process.env.DSH_TOKEN = tokenFrom(supplied || await promptToken())
  process.argv = [process.execPath, local('launcher.mjs'), ...argv]
  try {
    await import('../launcher.mjs')
  } finally {
    delete process.env.DSH_TOKEN
  }
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error('dtc:', error instanceof CliError ? error.message : '启动失败，请检查本地 DSH Web 地址、认证和工作目录。')
    process.exitCode = 1
  }
}
