#!/usr/bin/env node
import { runCoreCli } from './cli.js'

runCoreCli().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
