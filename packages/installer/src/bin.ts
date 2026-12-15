#!/usr/bin/env node
import { InstallFailed } from './install-outcome.js'
import { runInstallerCli } from './cli.js'

runInstallerCli().catch((error: unknown) => {
  if (error instanceof InstallFailed) {
    process.exitCode = 1
    return
  }
  if (process.argv.includes('--json')) {
    console.log(
      JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }),
    )
  } else {
    console.error(error instanceof Error ? error.message : String(error))
  }
  process.exitCode = 1
})
