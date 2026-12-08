# Repository Guidelines

## Project Structure & Module Organization

Nuvyn is a Vue 3 and TypeScript application backed by a Hono server and SQLite. Browser code lives in `src/`: reusable UI in `src/components/`, page-level views in `src/views/`, state and domain logic in `src/features/` and `src/composables/`, and shared utilities in `src/lib/`. Server routes and persistence code live in `server/`; cross-runtime contracts belong in `shared/`. Static assets are stored in `public/`, vault Markdown content defaults to `src/content/`, browser tests live in `e2e/`, and maintenance scripts live in `scripts/`. Keep current documentation in `docs/`; treat `docs/archive/` as historical context only.

## Build, Test, and Development Commands

- `npm ci`: install the locked dependency set. Use Node.js 22 or 24.
- `npm run dev`: start the Vite development server, normally on port 5173.
- `npm run typecheck`: type-check both browser and server projects.
- `npm run build`: run project references through `vue-tsc`, then create the production Vite bundle.
- `npm test`: run unit plus history and recovery integration suites.
- `npm run test:unit`: run the main Vitest suite; pass a path to target one test file.
- `npm run test:e2e`: run Playwright browser coverage.
- `npm run lint:icons`: verify icon-system conventions.

## Coding Style & Naming Conventions

Follow the existing two-space indentation, single quotes in TypeScript, and semicolon-free style. Prefer Vue Composition API with `<script setup lang="ts">`. Name components and Vue files in PascalCase (`LedgerDatePicker.vue`), composables with a `use` prefix, functions and variables in camelCase, and CSS classes in kebab-case. Reuse existing Naive UI components, Ledger tokens, and shared protocol types before introducing abstractions. There is no general formatter command; keep edits focused and run `git diff --check`.

## Testing Guidelines

Vitest tests use `*.test.ts` under colocated `__tests__/` directories. Server tests follow the same pattern in `server/__tests__/`; Playwright specifications live in `e2e/`. Add focused tests for changed behavior, especially persistence, migrations, filtering, recovery, and timezone logic.

### Development Phase

Optimize for fast iteration; do not run tests by default after each change.

- For routine UI, CSS, layout, spacing, copy, and icon changes, do not proactively run tests.
- For small code changes, inspect the affected code and Git diff; do not repeat typecheck, build, unit tests, or E2E after every iteration.
- For core business logic, database migrations, data safety, or complex algorithms, run the directly relevant focused tests when useful.
- During local UI review and design iteration, do not run the full test suite.
- If the user explicitly requests tests or verification, follow that request.

### Commit, Push, and Release Phase

Run necessary validation when the user explicitly asks to commit, push, or release. Consider the cumulative changes and validate them together rather than rerunning the same checks after every development edit.

- Run the relevant static checks and tests for the accumulated change set.
- Prefer GitHub Actions for full-suite validation when it provides the same coverage; avoid duplicating the full CI suite locally without a reason.
- For releases, confirm all required CI checks pass before creating or pushing a release tag.
- Never skip CI, weaken tests, or change test configuration to hide failures.

### Development Delivery Report

After development changes, briefly report what changed, which files were affected, what the user should review, and which checks were run. If no tests were run, state: “Tests were not run; they are deferred to the commit-stage validation.” Never describe unrun tests as passing.

## Software Entropy & Maintainability

- Prefer the smallest change that satisfies the requirement. Avoid unnecessary abstractions, framework layers, and global state.
- Reuse existing authoritative domain rules, components, and infrastructure. Keep one authoritative implementation per business invariant; align intentional platform or domain variants through explicit contracts and tests.
- Remove superseded implementations only when safe. If compatibility requires retaining them, document their purpose and removal criteria.
- Introduce dependencies only for a concrete need that existing capabilities cannot meet.
- Respect the boundaries between `src/`, `server/`, `shared/`, and Workspaces. Justify new cross-layer dependencies and keep shared logic independent of browser or server infrastructure where practical.
- Keep current documentation aligned with shipped behavior. Archive completed plans and superseded specifications while preserving historical references.
- Refactor to reduce cognitive complexity, coupling, change impact, and maintenance cost, not merely file size or line count. Prefer incremental, behavior-preserving improvements.
- Preserve essential complexity for correctness, data integrity, security, compatibility, and crash recovery. Never remove safety checks, historical recovery support, or regression coverage just to make code shorter.
- Treat static-analysis findings as candidates until runtime, dynamic, test, and compatibility usage has been verified. Do not hide a runtime cycle behind a dynamic import.
- Check async ownership where results are published, not just when requests start or finish. Keep request and session identity separate, and clean up observers, timers, listeners, and descriptors at the end of their owner’s lifetime. Use a deterministic regression test instead of a delay.
- Put durability before deduplication: preserve identity checks, lock and write order, and genuine I/O errors. Do not rewrite shipped migrations or treat process-kill recovery as proof of hardware power-loss durability.
- Leave stable modules alone when there is no concrete maintenance problem. Size or duplication alone is not a reason to start another refactor.

## Commit & Pull Request Guidelines

Recent history follows Conventional Commit-style subjects such as `feat(ledger): ...`, `feat: ...`, and `fix: ...`; keep subjects imperative and scoped when useful. Pull requests should explain the user-visible outcome, note data or migration impact, list verification commands, link related issues, and include screenshots for UI changes. Never commit credentials, generated `dist/`, local databases, or private vault content.

## Git Attribution Rules

- Never add AI attribution to commit messages.
- Never add `Co-Authored-By` for Claude, Codex, ChatGPT, Anthropic, OpenAI, or another AI system.
- Never add `Generated-By` or `Assisted-By` trailers.
- Git author and committer identity must come only from the repository owner's configured Git identity.

## Date and Time Picker Guidelines

- Date, time, and datetime selectors inside editing dialogs, sheets, or overflow-constrained containers must use an independent, correctly mounted overlay or modal. Prefer the established LedgerDateTimePicker interaction pattern.
- Preserve lightweight anchored popovers for page-level filters, period selection, and calendar navigation when they work reliably.
- Never allow a temporal picker panel to be clipped by its parent container, hidden behind another dialog, or extend beyond the usable viewport.
- Do not fix clipping by removing the parent container's overflow constraints, increasing its height, or applying arbitrary global z-index values.
- Reuse existing temporal picker components and shared styles before introducing another implementation.
- On desktop and tablet, independent picker dialogs should be centered when space permits. On phones, follow the existing bottom-sheet presentation and safe-area handling.
- Preserve manual date and time entry where supported. Manual input and picker confirmation must enforce identical validation and disabled-state rules.
- Selecting a draft value inside an independent picker must not modify the committed form value until confirmation. Cancel must preserve the original value.
- Preserve required, optional, clearable, disabled, error, and accessibility semantics.
- Escape must close the topmost picker before closing its parent editor. Closing the parent, locking Diary, signing out, or leaving the workspace must clean up child overlays and stale state.
- Keep domain-specific date and timezone semantics intact. Diary civil dates and Ledger configured-timezone values must not be silently converted into browser-local instants.
- Verify complete panel visibility, month/year navigation, confirmation, cancellation, and focus behavior across desktop, tablet, and phone layouts.
- Support both Ink and Violet brand themes and light/dark display modes.
- Keep scrollbars visually hidden where required by the existing workspace design while preserving necessary scrolling.
