import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooManyRequestsException } from './too-many-requests.exception.js';
import { HttpTwilioVerifyClient, type VerifyOptions } from './twilio-verify.client.js';
import { TwilioWhatsAppVerificationProvider } from './phone-verification.provider.js';
import { AmbiguousVerificationDispatch } from './verification-dispatch.js';

const whatsapp = {
  channel: 'whatsapp' as const,
  serviceSid: `VA${'c'.repeat(32)}`,
};
const verificationSid = `VE${'e'.repeat(32)}`;
const checkOptions = { ...whatsapp, verificationSid };

describe('HttpTwilioVerifyClient', () => {
  const client = new HttpTwilioVerifyClient();
  const fetchMock = vi.fn();
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubEnv('RIDERS_DEPLOY_ENV', undefined);
    vi.stubEnv('TWILIO_API_KEY_SID', undefined);
    vi.stubEnv('TWILIO_API_KEY_SECRET', undefined);
    process.env.TWILIO_ACCOUNT_SID = 'AC' + 'a'.repeat(32);
    process.env.TWILIO_AUTH_TOKEN = 'test-auth-token-value';
    process.env.JWT_ACCESS_SECRET = '0123456789abcdef0123456789abcdef';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.WHATSAPP_VERIFICATION_SERVICE_SID;
    delete process.env.WHATSAPP_VERIFICATION_SENDER;
    delete process.env.JWT_ACCESS_SECRET;
    warn.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('starts a WhatsApp verification on the configured service without logging the code or sender', async () => {
    process.env.WHATSAPP_VERIFICATION_SERVICE_SID = `VA${'c'.repeat(32)}`;
    process.env.WHATSAPP_VERIFICATION_SENDER = '+263771000000';
    fetchMock.mockResolvedValue(jsonResponse(201, { sid: verificationSid, to: '+263771234567' }));
    const started = await client.startVerification('+263771234567', {
      channel: 'whatsapp',
      serviceSid: process.env.WHATSAPP_VERIFICATION_SERVICE_SID,
    });
    expect(started.sid).toBe(verificationSid);
    expect(started.generatedAt).toBeNull();
    expect(started.acceptedAt).toBeInstanceOf(Date);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(process.env.WHATSAPP_VERIFICATION_SERVICE_SID);
    expect(init.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
    });
    expect(String(init.body)).toContain('Channel=whatsapp');
    expect(String(init.body)).not.toContain(process.env.WHATSAPP_VERIFICATION_SENDER);
    expect(warn).not.toHaveBeenCalled();
  });

  it('uses Twilio date_created as the acceptance time', async () => {
    const generated = new Date('2026-10-23T11:59:30.000Z');
    fetchMock.mockResolvedValue(jsonResponse(201, {
      sid: verificationSid,
      date_created: 'Thu, 23 Oct 2026 11:59:30 +0000',
    }));
    const started = await client.startVerification('+263771234567', whatsapp);
    expect(started.generatedAt?.toISOString()).toBe(generated.toISOString());
    expect(started.acceptedAt.toISOString()).toBe(generated.toISOString());
  });

  it('does not send SMS when the WhatsApp channel is omitted', async () => {
    await expect(client.startVerification('+263771234567')).rejects.toMatchObject({
      message: 'WhatsApp verification is unavailable',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('treats an approved check as success and any other code as failure', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: 'approved', valid: true }));
    await expect(client.checkVerification('+263771234567', '123456', checkOptions)).resolves.toBe(true);
    const checkBody = String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body);
    expect(checkBody).toContain(`VerificationSid=${verificationSid}`);
    expect(checkBody).not.toContain('To=');
    expect(checkBody).not.toContain('263771234567');
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: 'pending', valid: false }));
    await expect(client.checkVerification('+263771234567', '000000', checkOptions)).resolves.toBe(false);
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { status: 404 }));
    await expect(client.checkVerification('+263771234567', '000000', checkOptions)).resolves.toBe(false);
  });

  it('does not call Twilio when credentials are missing', async () => {
    delete process.env.TWILIO_AUTH_TOKEN;
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toMatchObject({
      message: 'WhatsApp verification is not configured',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the restricted key for both starting and checking a Development WhatsApp verification', async () => {
    const keySid = `SK${'d'.repeat(32)}`;
    const keySecret = 'restricted-verify-key-secret';
    vi.stubEnv('RIDERS_DEPLOY_ENV', 'development');
    vi.stubEnv('TWILIO_API_KEY_SID', keySid);
    vi.stubEnv('TWILIO_API_KEY_SECRET', keySecret);
    delete process.env.TWILIO_AUTH_TOKEN;
    fetchMock.mockResolvedValueOnce(jsonResponse(201, { sid: verificationSid }));
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { status: 'approved' }));

    await client.startVerification('+31612345678', whatsapp);
    await expect(client.checkVerification('+31612345678', '123456', checkOptions)).resolves.toBe(true);

    const authorization = `Basic ${Buffer.from(`${keySid}:${keySecret}`).toString('base64')}`;
    expect(fetchMock).toHaveBeenNthCalledWith(1, expect.stringContaining('/Verifications'), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: authorization }),
    }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, expect.stringContaining('/VerificationCheck'), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: authorization }),
    }));
  });

  it('refuses partial restricted credentials and never falls back to the account token in Development', async () => {
    vi.stubEnv('TWILIO_API_KEY_SECRET', 'restricted-verify-key-secret');
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(ServiceUnavailableException);
    vi.stubEnv('TWILIO_API_KEY_SECRET', undefined);
    vi.stubEnv('RIDERS_DEPLOY_ENV', 'development');
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('redacts the restricted key and secret from provider errors', async () => {
    const keySid = `SK${'d'.repeat(32)}`;
    const keySecret = 'restricted-verify-key-secret';
    vi.stubEnv('TWILIO_API_KEY_SID', keySid);
    vi.stubEnv('TWILIO_API_KEY_SECRET', keySecret);
    fetchMock.mockResolvedValue(jsonResponse(401, { message: `Rejected ${keySid} with ${keySecret}` }));

    await expect(client.startVerification('+31612345678', whatsapp)).rejects.toBeInstanceOf(ServiceUnavailableException);
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain('Rejected [redacted] with [redacted]');
    expect(message).not.toContain(keySid);
    expect(message).not.toContain(keySecret);
  });

  it('surfaces Twilio rate limits without the response body', async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { message: 'secret upstream detail' }));
    await expect(client.checkVerification('+263771234567', '123456', checkOptions)).rejects.toBeInstanceOf(TooManyRequestsException);
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs Twilio status and code when WhatsApp verification is unavailable', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, {
      code: 20003,
      message: 'Authenticate failed for +263771234567',
      more_info: 'https://www.twilio.com/docs/errors/20003',
    }));

    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toMatchObject({
      message: 'WhatsApp verification is unavailable',
    });

    const logged = warn.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');
    expect(logged).toContain('httpStatus=401');
    expect(logged).toContain('twilioCode=20003');
    expect(logged).toContain('accountSidSuffix=aaaa');
    expect(logged).toContain('serviceSidSuffix=cccc');
    expect(logged).toContain('destinationCountry=+263');
    expect(logged).toContain('message=Authenticate failed for [phone]');
    expect(logged).not.toContain('+263771234567');
    expect(logged).not.toContain('771234567');
    expect(logged).not.toContain(process.env.TWILIO_ACCOUNT_SID);
    expect(logged).not.toContain(whatsapp.serviceSid);
    expect(logged).not.toContain(process.env.TWILIO_AUTH_TOKEN);
    expect(logged).not.toContain('Authorization');
  });

  it('logs a Dutch destination as +31 without the rest of the number', async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { code: 21608, message: 'The number +31612345678 is unverified' }));

    await expect(client.startVerification('+31612345678', whatsapp)).rejects.toMatchObject({
      message: 'WhatsApp verification is unavailable',
    });

    const logged = warn.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');
    expect(logged).toContain('httpStatus=403');
    expect(logged).toContain('twilioCode=21608');
    expect(logged).toContain('destinationCountry=+31');
    expect(logged).not.toContain('+31612345678');
    expect(logged).not.toContain('612345678');
    expect(logged).not.toContain(process.env.TWILIO_AUTH_TOKEN);
  });

  it('redacts secrets from Twilio and network failure logs', async () => {
    const serviceSid = whatsapp.serviceSid;
    fetchMock.mockRejectedValueOnce(new TypeError(
      `connect failed https://verify.twilio.com/v2/Services/${serviceSid}/Verifications for +263771234567 Basic ${process.env.TWILIO_AUTH_TOKEN} Bearer ${process.env.JWT_ACCESS_SECRET}`,
    ));

    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(AmbiguousVerificationDispatch);

    const logged = warn.mock.calls.map((call: unknown[]) => String(call[0])).join('\n');
    expect(logged).toContain('httpStatus=none');
    expect(logged).toContain('twilioCode=none');
    expect(logged).toContain('accountSidSuffix=aaaa');
    expect(logged).toContain('serviceSidSuffix=cccc');
    expect(logged).toContain('destinationCountry=+263');
    expect(logged).toContain('[url]');
    expect(logged).toContain('[phone]');
    expect(logged).toContain('Basic [redacted]');
    expect(logged).toContain('Bearer [redacted]');
    expect(logged).not.toContain('+263771234567');
    expect(logged).not.toContain(serviceSid);
    expect(logged).not.toContain(process.env.TWILIO_AUTH_TOKEN);
    expect(logged).not.toContain(process.env.JWT_ACCESS_SECRET);
  });

  it('treats a provider timeout as an ambiguous dispatch and a rejection as unavailable', async () => {
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    fetchMock.mockRejectedValueOnce(timeout);
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(AmbiguousVerificationDispatch);

    fetchMock.mockResolvedValueOnce(jsonResponse(400, { code: 60200, message: 'Invalid parameter' }));
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(ServiceUnavailableException);

    fetchMock.mockResolvedValueOnce(jsonResponse(429, { message: 'Too many requests' }));
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(TooManyRequestsException);

    fetchMock.mockResolvedValueOnce(jsonResponse(500, { message: 'internal' }));
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(AmbiguousVerificationDispatch);

    fetchMock.mockResolvedValueOnce(new Response('not-json', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(AmbiguousVerificationDispatch);

    const reset = new TypeError('fetch failed');
    reset.cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    fetchMock.mockRejectedValueOnce(reset);
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(AmbiguousVerificationDispatch);

    const refused = new TypeError('fetch failed');
    refused.cause = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    fetchMock.mockRejectedValueOnce(refused);
    await expect(client.startVerification('+263771234567', whatsapp)).rejects.toBeInstanceOf(ServiceUnavailableException);

    const fetchesBeforeUnboundCheck = fetchMock.mock.calls.length;
    await expect(client.checkVerification('+263771234567', '123456', whatsapp)).resolves.toBe(false);
    expect(fetchMock.mock.calls.length).toBe(fetchesBeforeUnboundCheck);
  });

  it('asks Twilio to check the stored verification sid', async () => {
    process.env.WHATSAPP_VERIFICATION_ENABLED = 'true';
    process.env.WHATSAPP_VERIFICATION_PROVIDER = 'twilio';
    process.env.WHATSAPP_VERIFICATION_SERVICE_SID = whatsapp.serviceSid;
    process.env.WHATSAPP_VERIFICATION_SENDER = '+263771000000';
    const calls: VerifyOptions[] = [];
    const provider = new TwilioWhatsAppVerificationProvider({
      async startVerification() {
        return { sid: verificationSid, generatedAt: null, acceptedAt: new Date() };
      },
      async checkVerification(_phone: string, _code: string, options: VerifyOptions = {}) {
        calls.push(options);
        return options.verificationSid === verificationSid;
      },
    });
    const context = {
      challengeId: 'challenge-1',
      phone: '+263771234567',
      purpose: 'LOGIN',
      codeHash: null,
    };
    await expect(provider.check('+263771234567', '123456', context)).resolves.toBe(false);
    await expect(provider.check('+263771234567', '123456', { ...context, verificationSid })).resolves.toBe(true);
    expect(calls.map((call) => call.verificationSid)).toEqual([undefined, verificationSid]);
  });
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
