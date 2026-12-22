/**
 * The most paths the backend's file identity check takes on either side (its
 * `PATH_LIMIT`); it refuses a call with more. Kept apart from the check itself
 * so the draft store can read it without loading the command layer.
 */
export const SAME_FILES_LIMIT = 4_096;
