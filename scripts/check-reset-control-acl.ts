import { verifyWindowsResetDirectory } from '../server/instanceReset/windowsControl.js'

const directory = process.argv[2]
if (process.platform !== 'win32' || !directory || process.argv.length !== 3) {
  console.error('Usage on Windows: node --import tsx scripts/check-reset-control-acl.ts <existing-control-directory>')
  process.exitCode = 1
} else {
  try {
    await verifyWindowsResetDirectory(directory)
    console.log('Reset control ACL verified')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    console.error(code ?? 'reset-control-check-failed')
    process.exitCode = 1
  }
}
