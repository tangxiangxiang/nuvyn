import { Hono } from 'hono'
import aiRoutes from './ai/routes.js'
import speechRoutes from './speech/routes.js'
import authRoutes from './auth/routes.js'
import assetRoutes from './assets/routes.js'
import attachmentRoutes from './attachments/routes.js'
import boardRoutes from './board/routes.js'
import boardFolderRoutes from './board/folderRoutes.js'
import boardMaterialRoutes from './board/materialRoutes.js'
import diaryLifeRoutes from './routes/diaryLife.js'
import diaryAttachmentRoutes from './routes/diaryAttachments.js'
import diaryAccessRoutes from './routes/diaryAccess.js'
import diaryMoodIconRoutes from './routes/diaryMoodIcons.js'
import historyRoutes from './history/routes.js'
import browserResetRoutes from './migration/browserResetRoutes.js'
import browserRestoreRoutes from './migration/browserRestoreRoutes.js'
import migrationSetupPackageRoutes from './migration/setupPackage.js'
import migrationRoutes from './migration/routes.js'
import { instanceWriteBoundary } from './migration/barrier.js'
import { authBoundary } from './auth/middleware.js'
import knowledgeIntegrityRoutes from './routes/knowledgeIntegrity.js'
import dataRepairRoutes from './routes/dataRepair.js'
import dataIntegrityRoutes from './routes/dataIntegrity.js'
import ownerEnrollmentRoutes from './routes/ownerEnrollment.js'
import noteBatchRoutes from './routes/noteBatch.js'
import noteImportRoutes from './routes/noteImport.js'
import folderRoutes from './routes/folders.js'
import healthRoutes from './routes/health.js'
import linkRoutes from './routes/links.js'
import markdownResourceRoutes from './routes/markdownResources.js'
import noteImageRoutes from './routes/noteImages.js'
import metadataRoutes from './routes/metadata.js'
import postRoutes from './routes/posts.js'
import tagRoutes from './routes/tags.js'
import vaultIdentityRoutes from './routes/vaultIdentity.js'
import { __setMetadataDbForTesting } from './routes/shared.js'
import vaultRoutes from './routes/vault.js'
import ledgerRoutes from './ledger/routes/index.js'
import projectRoutes from './routes/projects.js'
import homeRecentRoutes from './routes/homeRecent.js'
import homeActivityRoutes from './routes/homeActivity.js'

const app = new Hono()

export { __setMetadataDbForTesting }

// Register the exact default-protected boundary before every application
// route mount. Auth and liveness endpoints are allowed through by method and
// path inside the boundary; unknown /api/* paths fail closed.
app.use('/api/*', instanceWriteBoundary)
app.use('/api/*', authBoundary)

app.route('/', healthRoutes)
app.route('/', migrationRoutes)
app.route('/', migrationSetupPackageRoutes)
app.route('/', browserRestoreRoutes)
app.route('/', browserResetRoutes)
app.route('/api/auth', authRoutes)
app.route('/', vaultIdentityRoutes)
app.route('/', metadataRoutes)
app.route('/', folderRoutes)
app.route('/', noteBatchRoutes)
app.route('/', noteImportRoutes)
app.route('/', knowledgeIntegrityRoutes)
app.route('/', dataIntegrityRoutes)
app.route('/', ownerEnrollmentRoutes)
app.route('/', dataRepairRoutes)
app.route('/api/diary/life', diaryLifeRoutes)
app.route('/api/diary/attachments', diaryAttachmentRoutes)
app.route('/', diaryAccessRoutes)
app.route('/api/diary/mood-icons', diaryMoodIconRoutes)
app.route('/', postRoutes)
app.route('/', tagRoutes)
app.route('/', vaultRoutes)
app.route('/', linkRoutes)
app.route('/', markdownResourceRoutes)
app.route('/', noteImageRoutes)
app.route('/api/ai', aiRoutes)
app.route('/api/speech', speechRoutes)
app.route('/api/assets', assetRoutes)
app.route('/api/attachments', attachmentRoutes)
app.route('/api/board', boardRoutes)
app.route('/api/board-folders', boardFolderRoutes)
app.route('/api/board-materials', boardMaterialRoutes)
app.route('/api/history', historyRoutes)
app.route('/api/ledger', ledgerRoutes)
app.route('/api/projects', projectRoutes)
app.route('/api/home/recent', homeRecentRoutes)
app.route('/api/home/activity', homeActivityRoutes)

export default app
