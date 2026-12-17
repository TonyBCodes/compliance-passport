/**
 * senders.ts — sends reminder emails through Resend and texts through Twilio.
 *
 * WHY SMALL INTERFACES
 *   The reminder job only knows "an EmailSender can send an email" and "an
 *   SmsSender can send a text". The real ones below call Resend's and
 *   Twilio's web APIs; the tests use stand-ins that record messages
 *   instead (tests/doubles/), so no test ever sends a real message or
 *   needs a real key.
 *
 * WHY PLAIN fetch AND NOT THE VENDORS' LIBRARIES
 *   Each is a single web request. Passing in `fetch` lets the tests check
 *   the exact request (address, headers, body) with no network at all, and
 *   keeps two large libraries out of the app.
 *
 * SECRETS
 *   API keys come from the environment (RESEND_API_KEY, TWILIO_ACCOUNT_SID,
 *   TWILIO_AUTH_TOKEN), never from code, and are never logged. Error
 *   messages include the HTTP status only, never the message or address.
 *
 * API REFERENCES (checked Dec 14, 2026 ET)
 *   Resend:  POST https://api.resend.com/emails, Bearer key, JSON body,
 *            optional Idempotency-Key header (a retry with the same key is
 *            not sent twice).
 *            https://resend.com/docs/api-reference/emails/send-email
 *   Twilio:  POST https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json,
 *            Basic auth (account SID + auth token), form-encoded To, Body and
 *            MessagingServiceSid (or From).
 *            https://www.twilio.com/docs/messaging/api/message-resource
 */

/** One outgoing email. */
export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Same key = same email: protects against double sends on retry. */
  idempotencyKey: string;
  /**
   * Extra email headers, e.g. List-Unsubscribe, which lets Gmail and
   * others show their own "Unsubscribe" button (they expect it on regular
   * automated email).
   */
  headers?: Record<string, string>;
}

/** One outgoing text message. */
export interface OutgoingSms {
  to: string;
  body: string;
}

export interface EmailSender {
  send(email: OutgoingEmail): Promise<{ id: string }>;
}

export interface SmsSender {
  send(sms: OutgoingSms): Promise<{ id: string }>;
}

/** A send that the provider refused. Carries the HTTP status, nothing personal. */
export class SendError extends Error {
  constructor(
    readonly provider: 'resend' | 'twilio',
    readonly status: number,
  ) {
    super(`${provider} refused the message (HTTP ${status})`);
  }
}

type Fetch = typeof fetch;

/**
 * ResendEmailSender — sends email through Resend.
 * Takes (constructor): the API key, the "from" address (on a domain with
 * SPF, DKIM and DMARC set up: security baseline "Messaging"), and
 * optionally a fetch function (tests pass a fake).
 */
export class ResendEmailSender implements EmailSender {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async send(email: OutgoingEmail): Promise<{ id: string }> {
    const res = await this.fetchFn('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        // Resend keeps idempotency keys for 24 hours and allows up to 256 characters.
        'Idempotency-Key': email.idempotencyKey.slice(0, 256),
      },
      body: JSON.stringify({
        from: this.from,
        to: [email.to],
        subject: email.subject,
        text: email.text,
        html: email.html,
        ...(email.headers ? { headers: email.headers } : {}),
      }),
    });
    if (!res.ok) throw new SendError('resend', res.status);
    const json = (await res.json()) as { id?: unknown };
    return { id: typeof json.id === 'string' ? json.id : '' };
  }
}

/**
 * TwilioSmsSender — sends texts through Twilio.
 * Takes (constructor): the account SID, the auth token, the Messaging
 * Service SID (a Messaging Service handles the sending number, STOP
 * replies and US A2P 10DLC registration), and optionally a fetch function.
 */
export class TwilioSmsSender implements SmsSender {
  constructor(
    private readonly accountSid: string,
    private readonly authToken: string,
    private readonly messagingServiceSid: string,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  async send(sms: OutgoingSms): Promise<{ id: string }> {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.accountSid)}/Messages.json`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.accountSid}:${this.authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: sms.to, Body: sms.body, MessagingServiceSid: this.messagingServiceSid }).toString(),
    });
    if (!res.ok) throw new SendError('twilio', res.status);
    const json = (await res.json()) as { sid?: unknown };
    return { id: typeof json.sid === 'string' ? json.sid : '' };
  }
}

/**
 * sendersFromEnv — builds the real senders from environment settings.
 * Throws a clear error naming the missing setting (never its value).
 */
export function sendersFromEnv(env: NodeJS.ProcessEnv = process.env): { email: EmailSender; sms: SmsSender } {
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set.`);
    return value;
  };
  return {
    email: new ResendEmailSender(need('RESEND_API_KEY'), need('RESEND_FROM')),
    sms: new TwilioSmsSender(need('TWILIO_ACCOUNT_SID'), need('TWILIO_AUTH_TOKEN'), need('TWILIO_MESSAGING_SERVICE_SID')),
  };
}
