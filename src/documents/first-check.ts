/**
 * first-check.ts — turns what the AI reader said about an upload into a
 * short, plain-English "first check" for the reviewer.
 *
 * WHY THIS FILE EXISTS (owner ask, Dec 18, 2026 ET)
 *   When the person uploading says what a document is for ("this is my
 *   CPR card"), the AI can do an initial verification: does it look like
 *   a CPR card, are the dates readable, has it already run out? This file
 *   sums that up as a few findings and one overall tone, so the review
 *   page and the queue can show "Looks right" or "Check this" at a glance.
 *
 * WHAT IT IS NOT
 *   It never approves or rejects anything. A person still decides every
 *   upload, and the database refuses a decision made without one
 *   (app.guard_document_review). The findings are only a reading aid.
 *
 * No rule is hard-coded here (house rule 3): names come from the rule
 * pack's candidate list, and whether a credential is still valid is left
 * to the engine once it is approved. The one date test below only compares
 * the printed end date with today, which needs no rule.
 */
import type { ExtractionCandidate } from '../extraction/output-schema.js';
import type { ExtractionRecord } from './ports.js';

/** One line of the first check. */
export interface FirstCheckFinding {
  /** good = supports approving; warn = look closely; bad = probably wrong. */
  tone: 'good' | 'warn' | 'bad';
  text: string;
}

/** The whole first check: findings plus the worst tone among them. */
export interface FirstCheck {
  /**
   * The overall verdict: the worst finding's tone, or "none" when the AI
   * did not read the document at all (switched off, refused, failed).
   */
  tone: 'good' | 'warn' | 'bad' | 'none';
  /** A short label for badges: "Looks right", "Check this", "Probably wrong"... */
  label: string;
  findings: FirstCheckFinding[];
}

/** Badge words for each overall tone. */
const LABELS: Record<FirstCheck['tone'], string> = {
  good: 'AI: looks right',
  warn: 'AI: check closely',
  bad: 'AI: probably wrong',
  none: 'No AI check',
};

/**
 * firstCheck — builds the first check for one upload.
 *
 * Takes:
 *   intended    the credential type the uploader said it is for, or null
 *   extraction  the AI reader's latest result for the upload, or null
 *   candidates  the pack's credential types for this subject (for names)
 *   today       today's date as YYYY-MM-DD in the subject's time zone
 * Returns: the findings and overall tone (see FirstCheck).
 */
export function firstCheck(args: {
  intended: string | null;
  extraction: ExtractionRecord | null;
  candidates: ExtractionCandidate[];
  today: string;
}): FirstCheck {
  const { intended, extraction, candidates, today } = args;
  /** nameOf — the pack's plain name for a credential type id. */
  const nameOf = (type: string | null) => candidates.find((c) => c.credential_type === type)?.name ?? type ?? 'unknown';
  const findings: FirstCheckFinding[] = [];

  // No reading at all: say why, with no verdict.
  if (!extraction || extraction.outcome !== 'read' || !extraction.fields) {
    findings.push({ tone: 'warn', text: extraction?.message ?? 'The AI reader did not look at this upload. Please check it by eye.' });
    return { tone: 'none', label: LABELS.none, findings };
  }
  const f = extraction.fields;

  // 1. Is it what the uploader said it is?
  if (intended) {
    const said = nameOf(intended);
    if (f.matches_expected === 'no' || (f.credential_type && f.credential_type !== intended)) {
      const looksLike = f.credential_type && f.credential_type !== intended ? ` It looks more like ${nameOf(f.credential_type)}.` : '';
      findings.push({ tone: 'bad', text: `Uploaded as ${said}, but the AI does not think it is.${looksLike}` });
    } else if (f.matches_expected === 'yes' && f.credential_type === intended) {
      findings.push({ tone: 'good', text: `Looks like ${said}, as the uploader said.` });
    } else {
      findings.push({ tone: 'warn', text: `Uploaded as ${said}; the AI could not tell for sure that it is.` });
    }
  } else if (f.credential_type) {
    findings.push({ tone: 'warn', text: `The uploader did not say what it is for. The AI thinks it is ${nameOf(f.credential_type)}.` });
  } else {
    findings.push({ tone: 'warn', text: 'The uploader did not say what it is for, and the AI could not tell.' });
  }

  // 2. Dates: readable, and not already past?
  if (!f.issued_on && !f.expires_on) {
    findings.push({ tone: 'warn', text: 'No dates could be read. Type them from the document.' });
  }
  if (f.expires_on && f.expires_on < today) {
    findings.push({ tone: 'bad', text: `The printed end date (${f.expires_on}) has already passed.` });
  }
  if (f.issued_on && f.issued_on > today) {
    findings.push({ tone: 'warn', text: `The issue date (${f.issued_on}) is in the future. Check it was read correctly.` });
  }

  // 3. Warning signs.
  if (f.confidence === 'low') {
    findings.push({ tone: 'warn', text: 'The AI was not confident (blurry, ambiguous date, or it may be altered).' });
  }
  if (f.instructions_detected) {
    findings.push({ tone: 'bad', text: 'The document contains text that tried to give the AI instructions. It may have been altered.' });
  }
  // (A visible ID number is not a sign the document is wrong, so it is
  // left out here; the review form asks about it separately.)

  const tone = findings.some((x) => x.tone === 'bad') ? 'bad' : findings.some((x) => x.tone === 'warn') ? 'warn' : 'good';
  return { tone, label: LABELS[tone], findings };
}
