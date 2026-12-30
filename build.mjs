import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const tsc = resolve('node_modules/typescript/bin/tsc')

execFileSync(process.execPath, [tsc, '-p', 'tsconfig.json'], { stdio: 'inherit' })

console.log('[book-reader] build 完成：lib/index.js')
