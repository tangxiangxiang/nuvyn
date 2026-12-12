# Nuvyn Documentation

Nuvyn is a Personal OS for your digital life. It is a self-hosted, single-owner system that brings together knowledge, experiences, finances, and visual thinking while keeping its Markdown content and technical boundaries explicit.

The canonical product definition and long-term design principles are in [Nuvyn — Personal OS](product.md). This hub indexes current user, architecture, deployment, development, and design documentation.

## Product

- [Nuvyn — Personal OS](product.md)

## Getting Started

- [Quick Start](getting-started/quick-start.md)
- [Installation](getting-started/installation.md)
- [Configuration](getting-started/configuration.md)

## User Guide

- [Overview](user-guide/overview.md)
- [Diary (Current)](user-guide/diary.md)
- [Ledger (Current)](user-guide/ledger.md)
- [Vault and Archive Protocol](user-guide/vault.md)
- [Knowledge Integrity](user-guide/knowledge-integrity.md)
- [Editor and Draft Recovery](user-guide/editor.md)
- [Markdown Import](user-guide/vault.md#importing-markdown)
- [Markdown and Folder Bundle Import and Export](user-guide/markdown-bundle.md)
- [Markdown, Links, and Diagrams](user-guide/markdown.md)
- [AI](user-guide/ai.md)
- [Tags and Search](user-guide/tags-and-search.md)
- [History](user-guide/history.md)
- [Links and Backlinks](user-guide/links.md)

## Deployment

- [Deployment Overview](deployment/overview.md)
- [Docker](deployment/docker.md)
- [Docker Release Deployment](deployment/docker-release.md)
- [Runtime Configuration](deployment/configuration.md)
- [Security](deployment/security.md)
- [Backup and Restore](deployment/backup-and-restore.md)

## Architecture

- [Architecture Overview](architecture/overview.md)
- [Diary Architecture (Current)](architecture/diary.md)
- [Ledger Architecture (Current)](architecture/ledger.md)
- [Storage](architecture/storage.md)
- [Instance Migration foundation](architecture/instance-migration.md)
- [Edit and Save](architecture/edit-and-save.md)
- [Document Lifecycle](architecture/document-lifecycle.md)
- [Folder Bundle Architecture](architecture/folder-bundle.md)
- [History](architecture/history.md)
- [AI](architecture/ai.md)
- [Search and Indexing](architecture/search-and-indexing.md)
- [Markdown dependency analysis](architecture/markdown-dependencies.md)
- [Security Boundaries](architecture/security.md)
- [Crash Recovery](architecture/crash-recovery.md)

## Development

- [Development Setup](development/setup.md)
- [Project Structure](development/project-structure.md)
- [Testing](development/testing.md)
- [Continuous Integration](development/ci.md)

## Design

- [Ledger UI Language (Current)](design/ledger-ui-language.md)
- [PDF Export V1 PRD](design/pdf-export-prd.md)
- [PDF Export V1 Implementation Plan](design/pdf-export-implementation-plan.md)
- [Board V1 PRD](design/board-v1-prd.md)

- [Water Seal logo and brand motion](design/logo.md)
- [Appearance themes](design/appearance.md)
- [Icon System](design/icon-system.md)
- [Icon Usage](design/icon-usage.md)

## Migrations

- [Document Metadata Migration](migrations/document-metadata.md)

## Historical Documents

- [Diary](archive/diary/README.md)
- [Shiki migration](archive/shiki/README.md)
- [Markdown extensions](archive/markdown-extensions/README.md)
- [Ledger planning](archive/ledger/README.md)

[The documentation archive](archive/README.md) preserves completed plans, former specifications, implementation records, closure evidence, and freeze backlogs. It explains how Nuvyn evolved; it is not authoritative for current behavior. The [Diary V1 Final Closure](archive/closures/2026-09-14-diary-v1-final-closure.md) records the earlier closure decision.

## Documentation Conventions

- Put user-visible behavior in `docs/user-guide/`.
- Put deployment and operational procedures in `docs/deployment/`.
- Put current implementation architecture in `docs/architecture/`.
- Put contributor workflows in `docs/development/`.
- Put reusable visual-system rules in `docs/design/`.
- Put one-time, still-supported upgrade procedures in `docs/migrations/`.
- Put completed plans, superseded specifications, implementation records, closure reports, and freeze notes in `docs/archive/`.

Keep one authoritative document per topic and link to it from shorter summaries. Do not place implementation plans or closure reports directly under `docs/`.
