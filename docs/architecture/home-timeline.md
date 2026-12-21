# Home and recent activity

The authenticated root and the Nuvyn logo open Home. Login with no explicit destination still uses the existing default-workspace preference. Direct workspace links and the responsive workspace picker keep their existing behavior.

Home is a read-only view. No records are copied, indexed or saved by Home. Projects and the eventual default-navigation change are separate work.

- View one 14-day window at a time. Diary uses its civil dates; timed events appear at their start only and not before it. Todo uses the actual recorded completion time (including recurring occurrences); skipped and reopened tasks are not shown. Diary rows expose no journal text or attachments.
- Ledger uses its configured business timezone and existing finance calendar aggregates. Repayment shows principal, rather than classifying it again as an expense.
- Diary reads share the existing owner-scoped authorization, lock, unlock and remembered-device session. A lock clears rows and cancels in-flight reads; Ledger remains separate. The protected endpoint has no shared cache. Event and task scans have explicit limits; they fail visibly rather than returning data as though a partial scan were complete.
- Timeline rows lead to their source workspaces. No Projects, future agenda, technical activity feed, new privacy settings or database schema are introduced.
