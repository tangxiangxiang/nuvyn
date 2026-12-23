# Attachment library

Settings → Attachments opens the attachment gallery. Switch between
All, Note and Board without changing file ownership. Search and filter before
paging; names, dates and sizes sort the whole filtered result on the server.
The default is newest creation first, with unknown sort values last and
name/source/identity as tie-breakers. The browser remembers only view and sort.
Image preview arrows (and Left/Right) find the first relevant image on
neighboring pages, looking at one metadata page at a time and excluding
archived or ordinary files. Closing preview keeps the page and focuses its
previewed tile. The preview shows an image position only when it can count
the complete preview set from the loaded page or an image-only query.
The grid uses square tiles without cropping and displays UUID-named images
with just their format and size. List view still identifies files by name.
The footer shows the current result count, and shows storage size only for
the unfiltered library or recycle bin. Pagination controls appear only
when there are multiple pages. Grid and list use the same query. Selection is scoped to the
current page; opening an item shows its preview, while toolbar buttons open
one panel for metadata or references at a time. The Refresh attachment library icon beside
Upload refreshes both indexes without changing the query. Browsing does not
read audit records. Active storage and recycle-bin storage are reported in
their respective footers, and incomplete results are shown only when relevant.

The full catalog still reads Vault files, Board assets and Board materials.
The attachment library shows Note images and files and user-facing Board
images. Standalone Board material entries are managed only in the Board
material library. A material used as an image in a Board scene keeps its image
identity; the attachment library does not add a second row or copy the asset.
The library also excludes assets whose only verified use is as a live Board
thumbnail.
Scene uses, direct Note image uses and unverified uses are kept; a Note embed of
a Board alone does not make its thumbnail a user attachment. The same visible
set feeds search, sorting, pagination and library storage totals, not the whole
instance's storage. Hidden items remain in the underlying catalog and reference
checks. When Note coverage is incomplete, the library keeps possible user
resources visible rather than guessing.

A Board asset can additionally appear in Note when the reference index verifies a Note
link. All returns its existing identity only once. The library does not enumerate
Diary attachments, even when Diary is unlocked, or infer membership from
protected content. An incomplete Note reference index is called out rather
than treating the missing links as authoritative.

Image tiles use IntersectionObserver to queue existing authenticated previews
only in the visible area. At most three thumbnail reads or decodes are active;
files over 1 MiB or of unknown size share one of those slots serially. Leaving
the viewport cancels unfinished work. Where supported, the browser resizes
raster thumbnails to fit a 320px long edge while retaining aspect ratio. SVG
uses the existing server-sanitized vector; failed or unsupported files retain
the type icon. Grid thumbnails still transfer the original preview payload
once, within existing server caps. Resizing reduces retained tile size, not
network bytes. There is no stored thumbnail cache or new imaging service. Copy Markdown reference is available only for canonical
Vault images; raw Board IDs and temporary preview URLs are never offered as
persistent Markdown. Download is available where the existing safe image
preview can provide the bytes.

Recycle starts the existing per-item server preflight and then asks for
confirmation. Unsupported and unverified items are not moved. A batch renews
each eligible item's short-lived token just before moving it, because another
preflight can supersede its snapshot. The server still checks authorization,
reference coverage, identity and the current snapshot before each move. The
recycle bin uses the existing preview, restore, retention and audit contracts;
this feature does not add a permanent delete endpoint, a database migration
or any change to protected storage.

### Cleanup preflight recovery

The preflight for a managed Note upload or a registered Folder Bundle image uses the existing per-vault mutation
lock and attempts a fresh bounded reference scan even after a partial or
failed result. Concurrent scans share in-flight work; an unsuccessful
automatic attempt is retried at most once every five seconds. An incomplete
or stale snapshot cannot authorize a move. Confirmation still rechecks the
snapshot, file identity, both indexes and current references under the lock.

A missing image with a verified path up to the absent segment keeps its
exact reference edge (including if the file later returns), without blocking unrelated
attachments. A missing Board embed identified from a successful metadata read
is likewise local. Unverified paths, unreadable or changing Notes, incomplete
includes/snippets, pending imports, scan limits and orphaned Board reference
rows still block cleanup. The authenticated reference status response exposes
bounded diagnostic categories and sample relative identifiers, never Note
body text, raw errors or protected Diary paths.

On Windows with `NODE_ENV=development` (the default for Vite), recycling
tolerates the existing Windows-only `EPERM` or `EBADF` from directory sync
only after the directory handle opens and verifies. The move still requires
matching directory and file identities, same-filesystem hard links and the
SQLite recovery journal. An application crash is recoverable; this
compatibility path does not promise persistence after abrupt power loss.
Production and other platforms still require successful directory sync.

Folder Bundle project images retain their original paths and ownership records.
The catalog marks only valid registered images as eligible for preflight; the
server independently proves their imported digest and size and binds the
current physical generation to the signed token. The existing recycle journal
retains the original import ID, path, digest and generation while the active
Bundle registration is absent; an atomic state change transfers ownership out
of or back into the Bundle table. Purge removes only the verified journal
generation after a fresh reference scan. No schema or path migration is
needed. Arbitrary project files and snippets are not admitted. Recycled Bundle
images participate in integrity, export, restore, and Reset ownership checks.
Restore requires the unoccupied original path and a safe existing parent.
Board scene images remain independent UUID assets, not references to a
project-local file; their existing live and recycled Board protections remain
unchanged.

After a recycle or restore is durable, the mutation invalidates both index
snapshots and responds without waiting for rebuilds. A failed follow-up read
cannot turn a committed operation into a failure response. The gallery
removes each acknowledged recycled item immediately and reconciles the
current query separately. If cleanup preflight returns a structured resource
not-found response for an old row, the gallery refreshes the catalog and
re-runs the current query. It uses the refreshed results instead of treating
a preflight error as a successful recycle or issuing a second move.
