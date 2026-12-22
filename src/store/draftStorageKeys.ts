export const DRAFT_STORAGE_KEY = "goop.workspace-drafts.v2";
export const LEGACY_DRAFT_STORAGE_KEY = "goop.workspace-drafts.v1";
/**
 * Audio tag edits, kept apart from the drafts above: Goop v0.3.12 refuses
 * every draft when one entry is a kind it does not know, so these stay where
 * it never reads.
 */
export const TAG_EDIT_STORAGE_KEY = "goop.workspace-drafts.tag-edits.v1";
/** Prefix of numbered copies of saved drafts, taken before recovering what can be read or forgetting earlier sessions' edits. */
export const DRAFT_BACKUP_KEY = "goop.workspace-drafts.v2.unreadable";
