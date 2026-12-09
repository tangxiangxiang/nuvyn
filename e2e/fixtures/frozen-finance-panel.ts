// Standalone Vite test document. Never imported by the app or production router.
import { createApp } from 'vue'
import '../../src/ui/tokens.css'
import '../../src/style.css'
import '../../src/features/ledger/ledgerUi.css'
import '../../src/shiki.css'
import 'katex/dist/katex.min.css'
import FrozenFinancePanel from './FrozenFinancePanelFixture.vue'

createApp(FrozenFinancePanel).mount('#app')
