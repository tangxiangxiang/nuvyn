# Attachment library

Settings → Storage & attachments opens the attachment gallery. Switch between
All, Note and Board without changing file ownership. Search and filter before
paging; names, dates and sizes sort the whole filtered result on the server.
The footer reports the current result count and the active library's known
storage size. Grid and list use the same query. Selection is scoped to the
current page; opening an item shows its preview, while metadata, references and
maintenance stay collapsed until requested.

The catalog still reads Vault files, Board assets and Board materials. A Board
asset can additionally appear in Note when the reference index verifies a Note
link. All returns its existing identity only once. The library does not enumerate
Diary attachments, even when Diary is unlocked, or infer membership from
protected content. An incomplete Note reference index is called out rather
than treating the missing links as authoritative.

Image tiles lazily request existing authenticated previews for known files up
to 1 MiB. Larger or unknown-size resources use a file-type tile and are fetched
only on explicit preview. There is no stored thumbnail cache or new image
processing service. Copy Markdown reference is available only for canonical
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
