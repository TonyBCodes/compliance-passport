/**
 * action-state.ts — the answer every dashboard server action gives back
 * to its form: an error to show, a success message, or (for invites) a
 * one-time link. Kept in its own file so browser-side forms can import the
 * type without importing server code.
 */
export type ActionState = { error?: string; message?: string; link?: string };
