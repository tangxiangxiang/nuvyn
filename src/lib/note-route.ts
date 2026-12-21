// Production Note metadata is assigned a full UUID by documentMetadata.
// A UUID-shaped URL never falls back to a same-named path after a failed lookup.
export const noteDocumentIdPattern = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
const documentId = new RegExp(`^${noteDocumentIdPattern}$`)

export function noteDocumentUrl(id: string | null | undefined): string | null {
  return id && documentId.test(id) ? `/note/${id}` : null
}
