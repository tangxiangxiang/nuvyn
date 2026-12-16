import { MAX_DIARY_ATTACHMENT_BYTES } from '../../shared/diaryAttachments.js'

const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u

export const DIARY_ATTACHMENT_ENVELOPE_VERSION = 1
export const DIARY_ATTACHMENT_NONCE_BYTES = 12
const DIARY_ATTACHMENT_TAG_BYTES = 16
export const DIARY_ATTACHMENT_HEADER_BYTES = 1 + DIARY_ATTACHMENT_NONCE_BYTES + DIARY_ATTACHMENT_TAG_BYTES
export const MAX_DIARY_ATTACHMENT_ENVELOPE_BYTES = MAX_DIARY_ATTACHMENT_BYTES + DIARY_ATTACHMENT_HEADER_BYTES

export function isDiaryAttachmentUuid(id: string): boolean {
  return UUID_V4.test(id)
}

/** Checks the visible envelope only. Authenticating ciphertext requires the Diary key. */
export function isDiaryAttachmentEnvelope(size: number, version: number | undefined): boolean {
  return Number.isSafeInteger(size) && size >= DIARY_ATTACHMENT_HEADER_BYTES
    && size <= MAX_DIARY_ATTACHMENT_ENVELOPE_BYTES && version === DIARY_ATTACHMENT_ENVELOPE_VERSION
}
