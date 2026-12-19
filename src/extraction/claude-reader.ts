/**
 * claude-reader.ts — the isolated AI worker that reads dates from a document.
 *
 * WHAT "ISOLATED" MEANS HERE (security baseline, "Document pipeline and AI")
 *   - Inputs: only the file's bytes, its type, the list of credential
 *     types it may choose from, and (when the uploader said) which one of
 *     those it is expected to be. No company name, no person's name, no
 *     database connection, no storage access, no other customer's data.
 *     This file imports nothing from the database, storage or reminder
 *     code; tests/extraction/isolation.test.ts fails if that ever changes.
 *   - No tools: the request has no "tools" list, so the model can only
 *     answer, never act (no web, no code, no file access).
 *   - No credentials of ours reach the model; the API key is used only to
 *     make the call. In production this runs as its own server function
 *     whose only secret is ANTHROPIC_API_KEY.
 *   - Strict output: the API is asked for structured output matching
 *     output-schema.ts, and we check the answer again ourselves.
 *   - Its answer is only a suggestion. It is saved as a document_extraction
 *     and a person must approve it before anything counts.
 *
 * MODEL CHOICE
 *   Claude Opus 5.5 ("claude-opus-5-5") with medium effort: reading a few
 *   dates is not hard, but blurry phone photos and ambiguous date formats
 *   reward a careful reader. Server-side fallbacks are on: if the model's
 *   safety checks wrongly decline a document, the API retries on another
 *   model within the same call instead of failing.
 *
 * DATA RETENTION (owner to check before launch)
 *   Anthropic's API does not train on API data by default. Check the
 *   organization's retention setting in the Claude Console, and ask about
 *   zero data retention, before real documents are sent (security baseline,
 *   "Check each AI vendor's data-retention and training settings").
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { AllowedMediaType } from '../documents/file-checks.js';
import { cleanModelOutput, modelOutputSchema, type ExtractedFields, type ExtractionCandidate } from './output-schema.js';
import { buildUserInstruction, SYSTEM_PROMPT } from './prompt.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

/** What the worker is given: the file and the allowed answers. Nothing else. */
export interface ReadRequest {
  bytes: Uint8Array;
  mediaType: AllowedMediaType;
  candidates: ExtractionCandidate[];
  /**
   * The credential type the uploader said this is for (one of the
   * candidates), so the worker can also do a "first check" that the
   * document matches. null or missing when they did not say.
   */
  expected?: string | null;
}

/**
 * What the worker reports back.
 *   read        valid fields came back (they may still be wrong: a person checks)
 *   unreadable  the answer was missing or did not pass our checks
 *   refused     the model (and its fallback) declined to read it
 *   failed      a network or API error
 * Every outcome goes to a person; the last three ask them to type the dates.
 */
export type ReadOutcome =
  | { outcome: 'read'; model: string; fields: ExtractedFields }
  | { outcome: 'unreadable' | 'refused' | 'failed'; model: string; message: string };

/** Anything that can read a document. Tests use a stand-in. */
export interface DateReader {
  read(request: ReadRequest): Promise<ReadOutcome>;
}

/** The exact request type of the SDK's beta "parse" call. */
type ParseParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/**
 * The one SDK call the worker makes, written as a function type so tests
 * can pass a fake that records the request instead of calling the API.
 */
export type ParseCall = (params: ParseParams) => Promise<{
  stop_reason: string | null;
  parsed_output: unknown;
  model: string;
}>;

/**
 * buildReadParams — builds the exact API request for one document.
 *
 * Takes: the read request and the model id. Returns: the request body.
 * Why separate: tests check this request has no tools, uses structured
 * output, and keeps the document and instructions apart.
 */
export function buildReadParams(request: ReadRequest, model = DEFAULT_MODEL): ParseParams {
  const data = Buffer.from(request.bytes).toString('base64');
  // PDFs go in a "document" block; photos in an "image" block.
  const fileBlock: Anthropic.Beta.Messages.BetaContentBlockParam =
    request.mediaType === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
      : { type: 'image', source: { type: 'base64', media_type: request.mediaType, data } };

  return {
    model,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM_PROMPT,
    output_config: {
      effort: 'medium',
      format: betaZodOutputFormat(modelOutputSchema(request.candidates)),
    },
    messages: [
      {
        role: 'user',
        // The document first, then our instruction, as separate blocks:
        // the document's text never becomes part of our instruction.
        content: [fileBlock, { type: 'text', text: buildUserInstruction(request.candidates, request.expected ?? null) }],
      },
    ],
    // Deliberately no "tools", "mcp_servers" or "container": the worker
    // must not be able to do anything except answer.
  };
}

/**
 * ClaudeDateReader — reads one document with Claude.
 * Takes (constructor): the parse call to use, and optionally a model id.
 */
export class ClaudeDateReader implements DateReader {
  constructor(
    private readonly parse: ParseCall,
    private readonly model: string = DEFAULT_MODEL,
  ) {}

  /**
   * read — sends the document and returns a checked outcome.
   * Never throws: errors become "failed", so the upload still reaches a
   * person instead of getting stuck.
   */
  async read(request: ReadRequest): Promise<ReadOutcome> {
    let response: Awaited<ReturnType<ParseCall>>;
    try {
      response = await this.parse(buildReadParams(request, this.model));
    } catch (err) {
      // Log only the error class, never the document or the full message
      // (which could echo request content).
      const kind = err instanceof Anthropic.APIError ? `API error ${err.status ?? ''}`.trim() : 'request error';
      return { outcome: 'failed', model: this.model, message: `The date reader could not be reached (${kind}).` };
    }

    // Always check why the model stopped before reading its answer.
    if (response.stop_reason === 'refusal') {
      return { outcome: 'refused', model: response.model, message: 'The date reader declined this document. Please enter the dates by hand.' };
    }
    if (response.stop_reason === 'max_tokens') {
      return { outcome: 'unreadable', model: response.model, message: 'The date reader ran out of room before finishing.' };
    }

    const fields = cleanModelOutput(response.parsed_output, request.candidates, request.expected ?? null);
    if (!fields) {
      return { outcome: 'unreadable', model: response.model, message: 'The date reader did not return a usable answer.' };
    }
    return { outcome: 'read', model: response.model, fields };
  }
}

/**
 * claudeDateReaderFromEnv — the real worker, using ANTHROPIC_API_KEY from
 * the environment (never from code: house rule 6).
 */
export function claudeDateReaderFromEnv(): ClaudeDateReader {
  const client = new Anthropic();
  return new ClaudeDateReader((params) => client.beta.messages.parse(params));
}
