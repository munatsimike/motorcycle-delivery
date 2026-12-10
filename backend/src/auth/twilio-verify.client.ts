import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { TooManyRequestsException } from './too-many-requests.exception.js';
import { AmbiguousVerificationDispatch, providerAcceptanceAmbiguous } from './verification-dispatch.js';

const ACCOUNT_SID = /^AC[0-9a-f]{32}$/i;
const API_KEY_SID = /^SK[0-9a-f]{32}$/i;
const SERVICE_SID = /^VA[0-9a-f]{32}$/i;
const VERIFICATION_SID = /^VE[0-9a-f]{32}$/i;
const logger = new Logger('TwilioVerify');

export type VerifyChannel = 'whatsapp';

export type VerifyOptions = {
  channel?: VerifyChannel;
  serviceSid?: string;
  verificationSid?: string;
};

export type TwilioVerificationStart = {
  sid: string;
  /** Twilio date_created when the response includes a parseable one. */
  generatedAt: Date | null;
  /** date_created when it is trustworthy, otherwise the local response time. */
  acceptedAt: Date;
};

@Injectable()
export abstract class TwilioVerifyClient {
  abstract startVerification(phone: string, options?: VerifyOptions): Promise<TwilioVerificationStart>;
  abstract checkVerification(phone: string, code: string, options?: VerifyOptions): Promise<boolean>;
}

@Injectable()
export class HttpTwilioVerifyClient extends TwilioVerifyClient {
  async startVerification(phone: string, options: VerifyOptions = {}): Promise<TwilioVerificationStart> {
    const channel = requireWhatsApp(options);
    const response = await this.request('Verifications', { To: phone, Channel: channel }, options);
    if (response.status === 429) {
      throw new TooManyRequestsException('Too many verification attempts. Try again later.');
    }
    if (response.status >= 500) {
      await logHttpFailure('Verifications', response, phone, options);
      throw new AmbiguousVerificationDispatch();
    }
    if (!response.ok) {
      await logHttpFailure('Verifications', response, phone, options);
      throw new ServiceUnavailableException(unavailable());
    }
    const body = await readAcceptedJson(response);
    const sid = typeof body.sid === 'string' ? body.sid : '';
    if (!VERIFICATION_SID.test(sid)) {
      logTwilioFailure('Verifications', response.status, null, 'Verification response did not include a sid', phone, options);
      throw new AmbiguousVerificationDispatch();
    }
    const generatedAt = twilioTimestamp(body.date_created);
    const respondedAt = new Date();
    return {
      sid,
      generatedAt,
      acceptedAt: trustworthyAcceptance(generatedAt, respondedAt),
    };
  }

  async checkVerification(phone: string, code: string, options: VerifyOptions = {}): Promise<boolean> {
    requireWhatsApp(options);
    const verificationSid = options.verificationSid ?? '';
    if (!VERIFICATION_SID.test(verificationSid)) {
      return false;
    }
    const response = await this.request('VerificationCheck', { VerificationSid: verificationSid, Code: code }, options);
    if (response.status === 429) {
      throw new TooManyRequestsException('Too many verification attempts. Try again later.');
    }
    if (response.status === 404) {
      return false;
    }
    if (response.status >= 500) {
      await logHttpFailure('VerificationCheck', response, phone, options);
      throw new ServiceUnavailableException(unavailable());
    }
    if (!response.ok) {
      return false;
    }
    const body = await readJson(response);
    return body.status === 'approved' || body.valid === true;
  }

  private async request(
    action: 'Verifications' | 'VerificationCheck',
    fields: Record<string, string>,
    options: VerifyOptions,
  ): Promise<Response> {
    requireWhatsApp(options);
    const { username, secret, serviceSid } = credentials(options.serviceSid);
    const authorization = Buffer.from(`${username}:${secret}`).toString('base64');
    try {
      return await fetch(`https://verify.twilio.com/v2/Services/${serviceSid}/${action}`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authorization}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(fields),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      logTwilioFailure(action, null, null, networkFailureMessage(error), fields.To, options);
      if (action === 'Verifications' && providerAcceptanceAmbiguous(error)) {
        throw new AmbiguousVerificationDispatch();
      }
      throw new ServiceUnavailableException(unavailable());
    }
  }
}

function requireWhatsApp(options: VerifyOptions): VerifyChannel {
  if (options.channel !== 'whatsapp') {
    throw new ServiceUnavailableException('WhatsApp verification is unavailable');
  }
  return 'whatsapp';
}

function unavailable(): string {
  return 'WhatsApp verification is unavailable';
}

function credentials(serviceSidOverride: string | undefined): { username: string; secret: string; serviceSid: string } {
  const accountSid = process.env.TWILIO_ACCOUNT_SID ?? '';
  const serviceSid = serviceSidOverride ?? '';
  if (!ACCOUNT_SID.test(accountSid) || !SERVICE_SID.test(serviceSid)) {
    throw new ServiceUnavailableException('WhatsApp verification is not configured');
  }

  const apiKeySid = process.env.TWILIO_API_KEY_SID ?? '';
  const apiKeySecret = process.env.TWILIO_API_KEY_SECRET ?? '';
  if (process.env.RIDERS_DEPLOY_ENV === 'development' || apiKeySid || apiKeySecret) {
    if (!API_KEY_SID.test(apiKeySid) || !isToken(apiKeySecret)) {
      throw new ServiceUnavailableException('WhatsApp verification is not configured');
    }
    return { username: apiKeySid, secret: apiKeySecret, serviceSid };
  }

  const authToken = process.env.TWILIO_AUTH_TOKEN ?? '';
  if (!isToken(authToken)) {
    throw new ServiceUnavailableException('WhatsApp verification is not configured');
  }
  return { username: accountSid, secret: authToken, serviceSid };
}

export function trustworthyAcceptance(generatedAt: Date | null, responseAt: Date): Date {
  if (!generatedAt || Number.isNaN(generatedAt.getTime())) {
    return responseAt;
  }
  // A timestamp more than two minutes past the response is not usable.
  if (generatedAt.getTime() > responseAt.getTime() + 2 * 60_000) {
    return responseAt;
  }
  return generatedAt;
}

function twilioTimestamp(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isToken(value: string): boolean {
  return value.length >= 16 && !/[\r\n]/.test(value);
}

async function logHttpFailure(
  action: 'Verifications' | 'VerificationCheck',
  response: Response,
  phone: string,
  options: VerifyOptions,
): Promise<void> {
  const body = await readJson(response);
  const message = typeof body.message === 'string' ? sanitizeMessage(body.message) : 'Twilio Verify request failed';
  logTwilioFailure(action, response.status, twilioCode(body), message, phone, options);
}

function logTwilioFailure(
  action: 'Verifications' | 'VerificationCheck',
  httpStatus: number | null,
  twilioCode: number | null,
  message: string,
  phone: string | undefined,
  options: VerifyOptions = {},
): void {
  const serviceSid = options.serviceSid ?? process.env.WHATSAPP_VERIFICATION_SERVICE_SID;
  logger.warn(
    `Twilio Verify ${action} failed httpStatus=${httpStatus ?? 'none'} twilioCode=${twilioCode ?? 'none'} accountSidSuffix=${sidSuffix(process.env.TWILIO_ACCOUNT_SID)} serviceSidSuffix=${sidSuffix(serviceSid)} destinationCountry=${destinationCountry(phone)} message=${message}`,
  );
}

function sidSuffix(value: string | undefined): string {
  if (!value || value.length < 4) {
    return 'none';
  }
  return value.slice(-4);
}

function destinationCountry(phone: string | undefined): '+263' | '+31' | 'unknown' {
  if (phone?.startsWith('+263')) {
    return '+263';
  }
  if (phone?.startsWith('+31')) {
    return '+31';
  }
  return 'unknown';
}

function twilioCode(body: Record<string, unknown>): number | null {
  const code = body.code;
  if (typeof code === 'number' && Number.isInteger(code) && code > 0 && code < 1_000_000) {
    return code;
  }
  if (typeof code === 'string' && /^\d{1,6}$/.test(code)) {
    return Number(code);
  }
  return null;
}

function networkFailureMessage(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'Twilio request failed';
  }
  const cause = error.cause;
  const causeCode = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' && /^[A-Z0-9_]+$/.test(cause.code)
    ? cause.code
    : null;
  return sanitizeMessage([error.name, causeCode, error.message].filter((part) => part !== null && part.length > 0).join(' '));
}

function sanitizeMessage(value: string): string {
  const withoutSecrets = redactKnownSecrets(value)
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\+[1-9][\d\s().-]{6,18}\d/g, '[phone]')
    .replace(/\b(?:00)?263\d{9}\b/g, '[phone]')
    .replace(/\b07\d{8}\b/g, '[phone]')
    .replace(/\b(?:AC|SK|VA)[0-9a-f]{32}\b/gi, '[redacted]')
    .replace(/\bBasic\s+\S+/gi, 'Basic [redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}\b/g, '[redacted]')
    .replace(/\b\d{4,10}\b/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  return withoutSecrets.length > 0 ? withoutSecrets : 'Twilio Verify request failed';
}

function redactKnownSecrets(value: string): string {
  const secrets = [
    process.env.TWILIO_AUTH_TOKEN,
    process.env.TWILIO_ACCOUNT_SID,
    process.env.TWILIO_API_KEY_SID,
    process.env.TWILIO_API_KEY_SECRET,
    process.env.WHATSAPP_VERIFICATION_SERVICE_SID,
    process.env.WHATSAPP_VERIFICATION_SENDER,
    process.env.JWT_ACCESS_SECRET,
    process.env.DATABASE_URL,
  ].filter((item): item is string => typeof item === 'string' && item.length > 0);
  return secrets.reduce((redacted, secret) => redacted.split(secret).join('[redacted]'), value);
}

async function readAcceptedJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return {};
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await response.json();
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    return {};
  }
  return {};
}
