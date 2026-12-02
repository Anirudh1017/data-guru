#!/usr/bin/env node
/**
 * Cross-platform single-command launcher for DATA GURU (Windows, macOS, Linux).
 *
 * Usage:
 *   npm start                 (or: node scripts/start.mjs)
 *   npm run setup             (or: node scripts/start.mjs --setup-only)
 *   node scripts/start.mjs --no-reload
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT = path.resolve(__dirname, '..')
const BACKEND_DIR = path.join(ROOT, 'backend')
const FRONTEND_DIR = path.join(ROOT, 'frontend')

const IS_WIN = process.platform === 'win32'
const ARGS = new Set(process.argv.slice(2))
const SETUP_ONLY = ARGS.has('--setup-only')
const NO_RELOAD = ARGS.has('--no-reload')

const API_HOST = process.env.API_HOST || '127.0.0.1'
const API_PORT = process.env.API_PORT || '8000'
const WEB_HOST = process.env.WEB_HOST || '127.0.0.1'
const WEB_PORT = process.env.WEB_PORT || '5173'

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  amber: '\x1b[33m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  red: '\x1b[31m',
}

function log(tag, color, msg) {
  process.stdout.write(`${color}[${tag}]${C.reset} ${msg}\n`)
}

function probePython(cmd, baseArgs = []) {
  const res = spawnSync(cmd, [...baseArgs, '-c', 'import sys; print(sys.version_info[0], sys.version_info[1])'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (res.status !== 0 || !res.stdout) return null
  const [maj, min] = res.stdout.trim().split(/\s+/).map(Number)
  if (!Number.isFinite(maj) || maj < 3 || (maj === 3 && min < 10)) return null
  return { cmd, baseArgs, version: `${maj}.${min}` }
}

function hasBackendDeps(py) {
  const res = spawnSync(py.cmd, [...py.baseArgs, '-c', 'import fastapi, uvicorn, httpx, dotenv'], {
    stdio: 'ignore',
  })
  return res.status === 0
}

function findPython() {
  const venvRel = IS_WIN ? ['Scripts', 'python.exe'] : ['bin', 'python']
  const candidates = [
    { cmd: path.join(BACKEND_DIR, '.venv', ...venvRel), args: [] },
    { cmd: path.join(ROOT, '.venv', ...venvRel), args: [] },
    { cmd: path.join(BACKEND_DIR, 'venv', ...venvRel), args: [] },
    { cmd: path.join(ROOT, 'venv', ...venvRel), args: [] },
    { cmd: 'python3', args: [] },
    { cmd: 'python', args: [] },
    ...(IS_WIN ? [{ cmd: 'py', args: ['-3'] }] : []),
  ]

  let firstValid = null
  for (const c of candidates) {
    if (path.isAbsolute(c.cmd) && !fs.existsSync(c.cmd)) continue
    const found = probePython(c.cmd, c.args)
    if (!found) continue
    if (!firstValid) firstValid = found
    if (hasBackendDeps(found)) return { ...found, depsReady: true }
  }
  return firstValid ? { ...firstValid, depsReady: false } : null
}

function npmCmd(args) {
  return IS_WIN ? { cmd: 'cmd.exe', args: ['/d', '/s', '/c', 'npm', ...args] } : { cmd: 'npm', args }
}

function runSyncOrExit(label, cmd, args, cwd) {
  log('setup', C.cyan, `${label}...`)
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
  })
  if (res.status !== 0) {
    log('error', C.red, `${label} failed (exit code ${res.status ?? 'unknown'}).`)
    process.exit(res.status || 1)
  }
}

function pipePrefixed(stream, tag, color) {
  if (!stream) return
  let buf = ''
  stream.on('data', (chunk) => {
    buf += chunk.toString()
    let idx = buf.indexOf('\n')
    while (idx !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '')
      buf = buf.slice(idx + 1)
      if (line.length > 0) {
        process.stdout.write(`${color}[${tag}]${C.reset} ${line}\n`)
      }
      idx = buf.indexOf('\n')
    }
  })
  stream.on('end', () => {
    if (buf.trim()) {
      process.stdout.write(`${color}[${tag}]${C.reset} ${buf.trim()}\n`)
    }
  })
}

function killTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return
  try {
    if (IS_WIN) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
    } else {
      process.kill(-child.pid, 'SIGTERM')
    }
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      // Already exited
    }
  }
}

// ---------- 1. Detect Python & ensure backend dependencies ----------
const py = findPython()
if (!py) {
  log('error', C.red, 'Python 3.10+ was not found on PATH or in a local .venv.')
  log('error', C.red, 'Install Python 3.10+ from https://www.python.org/downloads/ and re-run `npm start`.')
  process.exit(1)
}

log('setup', C.green, `Using Python ${py.version} (${[py.cmd, ...py.baseArgs].join(' ')})`)

if (!py.depsReady) {
  runSyncOrExit(
    'Installing Python backend dependencies (backend/requirements.txt)',
    py.cmd,
    [...py.baseArgs, '-m', 'pip', 'install', '-r', 'requirements.txt'],
    BACKEND_DIR,
  )
}

// ---------- 2. Ensure SQLite database is seeded ----------
const dbPath = path.join(BACKEND_DIR, 'data_guru.db')
if (!fs.existsSync(dbPath)) {
  runSyncOrExit(
    'Seeding SQLite mandi database (backend/seed_data.py)',
    py.cmd,
    [...py.baseArgs, 'seed_data.py'],
    BACKEND_DIR,
  )
}

// ---------- 3. Ensure frontend node_modules is installed ----------
const nodeModulesPath = path.join(FRONTEND_DIR, 'node_modules')
if (!fs.existsSync(nodeModulesPath)) {
  const installSpec = npmCmd(['install'])
  runSyncOrExit('Installing frontend dependencies (frontend/package.json)', installSpec.cmd, installSpec.args, FRONTEND_DIR)
}

// ---------- 4. Check optional .env ----------
const envPath = path.join(BACKEND_DIR, '.env')
if (!fs.existsSync(envPath)) {
  log(
    'info',
    C.dim,
    'No backend/.env found — running with instant local rules. Copy backend/.env.example to backend/.env to enable Groq AI & Whisper voice.',
  )
}

if (SETUP_ONLY) {
  log('setup', C.green, 'All dependencies and database are ready. Run `npm start` to launch DATA GURU.')
  process.exit(0)
}

// ---------- 5. Launch backend + frontend together ----------
console.log('')
log('DATA GURU', C.bold + C.green, `App: http://${WEB_HOST}:${WEB_PORT}   |   API: http://${API_HOST}:${API_PORT}`)
log('DATA GURU', C.dim, 'Press Ctrl+C once to stop both servers cleanly.')
console.log('')

const backendArgs = [
  ...py.baseArgs,
  '-m',
  'uvicorn',
  'main:app',
  '--host',
  API_HOST,
  '--port',
  API_PORT,
  ...(NO_RELOAD ? [] : ['--reload']),
]

const frontendSpec = npmCmd(['run', 'dev', '--', '--host', WEB_HOST, '--port', WEB_PORT])

const backend = spawn(py.cmd, backendArgs, {
  cwd: BACKEND_DIR,
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: !IS_WIN,
})

const frontend = spawn(frontendSpec.cmd, frontendSpec.args, {
  cwd: FRONTEND_DIR,
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: !IS_WIN,
})

pipePrefixed(backend.stdout, 'backend', C.amber)
pipePrefixed(backend.stderr, 'backend', C.amber)
pipePrefixed(frontend.stdout, 'frontend', C.cyan)
pipePrefixed(frontend.stderr, 'frontend', C.cyan)

let shuttingDown = false
function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  console.log('')
  log('DATA GURU', C.dim, 'Stopping backend and frontend servers...')
  killTree(frontend)
  killTree(backend)
  process.exit(code)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

backend.on('exit', (code) => {
  if (!shuttingDown) {
    log('backend', C.red, `Exited unexpectedly (code ${code ?? 0}). Stopping frontend...`)
    shutdown(code || 1)
  }
})

frontend.on('exit', (code) => {
  if (!shuttingDown) {
    log('frontend', C.red, `Exited unexpectedly (code ${code ?? 0}). Stopping backend...`)
    shutdown(code || 1)
  }
})
