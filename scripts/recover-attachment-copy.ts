import { recoverFromStdin } from './recoveryInput.js'
import { recoverAttachmentCopy } from '../server/dataRepairRecovery.js'

await recoverFromStdin(recoverAttachmentCopy)
