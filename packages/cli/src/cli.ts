#!/usr/bin/env node
import { stripVTControlCharacters } from 'node:util'
import { errorMessage } from './errors.js'
import { runCli } from './cli-runner.js'

runCli().catch((error) => {
  console.error(stripVTControlCharacters(errorMessage(error)))
  process.exitCode = 1
})
