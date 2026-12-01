import { describe, expect, it } from 'vitest';
import type { EcocashSandboxConfig } from './ecocash-config.js';
import {
  buildChargeBody,
  HttpEcocashPaymentProvider,
  lookupPath,
  type EcocashLogEvent,
} from './ecocash-client.js';

const CONFIG: EcocashSandboxConfig = {
  enabled: true,
  environment: 'sandbox',
  baseUrl: 'https://developers.ecocash.co.zw',
  username: 'sandbox-user',
  password: 'sandbox-pass',
  merchantCode: 'ABC123',
  merchantNumber: '771234567',
  merchantPin: '2468',
  terminalId: 'TERM01',
  location: 'Harare',
  superMerchantName: 'Riders',
  merchantName: 'Riders',
  purchaseCategoryCode: 'Online Payment',
  chargeDescription: 'Riders wallet top-up',
};

const CHARGE = {
  clientCorrelator: '1234567890123456',
  referenceCode: 'RDR1234567890123456',
  endUserId: '771234567',
  amountCents: 250,
};

describe('EcoCash sandbox client', () => {
  it('builds the documented merchant charge and lookup path', () => {
    expect(buildChargeBody(CONFIG, CHARGE)).toEqual({
      clientCorrelator: CHARGE.clientCorrelator,
      referenceCode: CHARGE.referenceCode,
      tranType: 'MER',
      endUserId: '771234567',
      paymentAmount: {
        charginginformation: {
          amount: 2.5,
          currency: 'USD',
          description: 'Riders wallet top-up',
        },
        chargeMetaData: {
          channel: 'WEB',
          purchaseCategoryCode: 'Online Payment',
          onBeHalfOf: 'Riders',
        },
      },
      merchantCode: 'ABC123',
      merchantPin: '2468',
      merchantNumber: '771234567',
      countryCode: 'ZW',
      terminalID: 'TERM01',
      location: 'Harare',
      superMerchantName: 'Riders',
      merchantName: 'Riders',
    });
    expect(lookupPath(CHARGE)).toBe('/sandbox/payment/v1/771234567/transactions/amount/1234567890123456');
    expect(buildChargeBody(CONFIG, CHARGE)).not.toHaveProperty('notifyUrl');
  });

  it('sends Basic auth to the sandbox charge endpoint and redacts logs', async () => {
    const logs: EcocashLogEvent[] = [];
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const provider = new HttpEcocashPaymentProvider(async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        clientCorrelator: CHARGE.clientCorrelator,
        referenceCode: CHARGE.referenceCode,
        endUserId: CHARGE.endUserId,
        ecocashReference: 'MP260508.1439.T0782584',
        transactionOperationStatus: 'Charged',
        responseCode: '00',
      });
    }, { log: (event) => logs.push(event) }, CONFIG);

    const result = await provider.charge(CHARGE);
    expect(result.kind).toBe('transaction');
    expect(calls[0]?.url).toBe('https://developers.ecocash.co.zw/sandbox/payment/v1/transactions/amount/');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Basic ${Buffer.from('sandbox-user:sandbox-pass').toString('base64')}`);
    const logged = JSON.stringify(logs);
    expect(logged).not.toContain('2468');
    expect(logged).not.toContain('sandbox-pass');
    expect(logged).not.toContain('sandbox-user');
    expect(logged).not.toContain('771234567');
  });

  it('classifies a decline, a timeout, and a lookup miss', async () => {
    const declined = await client(async () => jsonResponse({ responseCode: '05' }, 422)).charge(CHARGE);
    expect(declined).toEqual({ kind: 'declined', httpStatus: 422, responseCode: '05' });

    const timedOut = await client(async () => {
      const error = new Error('timed out');
      error.name = 'TimeoutError';
      throw error;
    }).charge(CHARGE);
    expect(timedOut).toEqual({ kind: 'uncertain', reason: 'timeout' });

    const missing = await client(async (_url, init) => {
      expect(init.method).toBe('GET');
      return jsonResponse({}, 404);
    }).lookup(CHARGE);
    expect(missing).toEqual({ kind: 'not_found' });
  });

  it('keeps subscriber validation pending and does not log the provider PIN', async () => {
    const logs: EcocashLogEvent[] = [];
    const result = await new HttpEcocashPaymentProvider(async () => jsonResponse({
      clientCorrelator: '3637467336098310',
      referenceCode: 'RDR3637467336098310',
      endUserId: '771234567',
      serverReferenceCode: 'SRV-PENDING-1',
      ecocashReference: null,
      transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
      responseCode: null,
      ecocashResponseCode: 'PAUSED',
      responseMessage: 'PENDING_VALIDATION',
      currencyCode: 'USD',
      merchantPin: '4321',
      testPin: '4321',
      paymentAmount: {
        totalAmountCharged: 5,
        charginginformation: { amount: 5, currency: 'USD', description: 'Riders wallet top-up' },
      },
    }), { log: (event) => logs.push(event) }, CONFIG).lookup({
      clientCorrelator: '3637467336098310',
      endUserId: '771234567',
    });

    expect(result).toEqual({
      kind: 'pending',
      httpStatus: 200,
      transaction: {
        clientCorrelator: '3637467336098310',
        referenceCode: 'RDR3637467336098310',
        endUserId: '771234567',
        ecocashReference: null,
        serverReferenceCode: 'SRV-PENDING-1',
        transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
        responseCode: null,
        requestedAmountCents: 500,
        chargedAmountCents: 500,
        currency: 'USD',
      },
    });
    const logged = JSON.stringify(logs);
    expect(logged).not.toContain('4321');
    expect(logged).not.toContain('merchantPin');
    expect(logged).not.toContain('PENDING_VALIDATION');
    expect(logs[0]).toMatchObject({ outcome: 'pending', responseCode: null, httpStatus: 200 });
  });

  it('keeps the requested amount when nothing has been charged yet', async () => {
    const result = await client(async () => jsonResponse({
      clientCorrelator: CHARGE.clientCorrelator,
      referenceCode: CHARGE.referenceCode,
      endUserId: CHARGE.endUserId,
      transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
      paymentAmount: {
        totalAmountCharged: 0,
        charginginformation: { amount: 5, currency: 'USD' },
      },
    })).charge(CHARGE);
    expect(result.kind).toBe('pending');
    if (result.kind !== 'pending') return;
    expect(result.transaction.requestedAmountCents).toBe(500);
    expect(result.transaction.chargedAmountCents).toBe(0);
    expect(result.transaction.currency).toBe('USD');
  });

  it('keeps the USD 0.10 sandbox prompt pending and reads the nested amount', async () => {
    const logs: EcocashLogEvent[] = [];
    const result = await new HttpEcocashPaymentProvider(async () => jsonResponse({
      clientCorrelator: '3842721109171373',
      referenceCode: 'RDR3842721109171373',
      endUserId: '771234567',
      serverReferenceCode: 'SRV-PENDING-010',
      transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
      paymentAmount: {
        totalAmountCharged: 0,
        charginginformation: {
          amount: 0.1,
          currency: 'USD',
          description: 'Riders wallet top-up',
        },
      },
      merchantPin: '4321',
      currencyCode: 'USD',
      text: 'Transaction is pending subscriber validation',
    }), { log: (event) => logs.push(event) }, CONFIG).charge(CHARGE);

    expect(result).toEqual({
      kind: 'pending',
      httpStatus: 200,
      transaction: {
        clientCorrelator: '3842721109171373',
        referenceCode: 'RDR3842721109171373',
        endUserId: '771234567',
        ecocashReference: null,
        serverReferenceCode: 'SRV-PENDING-010',
        transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
        responseCode: null,
        requestedAmountCents: 10,
        chargedAmountCents: 0,
        currency: 'USD',
      },
    });
    const logged = JSON.stringify(logs);
    expect(logged).not.toContain('4321');
    expect(logged).not.toContain('merchantPin');
    expect(logs[0]).toMatchObject({ outcome: 'pending', responseCode: null });
  });

  it('records the sandbox FAILED lookup without treating it as a successful charge', async () => {
    const logs: EcocashLogEvent[] = [];
    const result = await new HttpEcocashPaymentProvider(async () => jsonResponse({
      clientCorrelator: '3842721109171373',
      referenceCode: 'RDR3842721109171373',
      endUserId: '771234567',
      serverReferenceCode: 'SRV-FAILED-010',
      transactionOperationStatus: 'FAILED',
      responseCode: null,
      ecocashResponseCode: 'FAILED',
      responseMessage: 'Transaction processing failed',
      ecocashReference: 'MP261201.1125.T5314742',
      merchantPin: '4321',
      testPin: '4321',
      source: 'RMP_INIT',
      type: 'MP',
      paymentAmount: {
        totalAmountCharged: 0.1,
        charginginformation: { amount: 0.1, currency: 'USD', description: 'Riders wallet top-up' },
      },
    }), { log: (event) => logs.push(event) }, CONFIG).lookup({
      clientCorrelator: '3842721109171373',
      endUserId: '771234567',
    });

    expect(result).toEqual({
      kind: 'failed',
      httpStatus: 200,
      transaction: {
        clientCorrelator: '3842721109171373',
        referenceCode: 'RDR3842721109171373',
        endUserId: '771234567',
        ecocashReference: 'MP261201.1125.T5314742',
        serverReferenceCode: 'SRV-FAILED-010',
        transactionOperationStatus: 'FAILED',
        responseCode: 'FAILED',
        responseMessage: 'Transaction processing failed',
        requestedAmountCents: 10,
        chargedAmountCents: 10,
        currency: 'USD',
      },
    });
    const logged = JSON.stringify(logs);
    expect(logged).not.toContain('4321');
    expect(logged).not.toContain('merchantPin');
    expect(logged).not.toContain('Transaction processing failed');
    expect(logs[0]).toMatchObject({ outcome: 'failed', responseCode: 'FAILED', httpStatus: 200 });
  });

  it('does not treat an HTTP 200 body without a recognised outcome as payment success', async () => {
    const empty = await client(async () => jsonResponse({ ok: true })).charge(CHARGE);
    expect(empty).toEqual({ kind: 'uncertain', reason: 'invalid_response' });
    const chargedWithoutCode = await client(async () => jsonResponse({
      clientCorrelator: CHARGE.clientCorrelator,
      referenceCode: CHARGE.referenceCode,
      endUserId: CHARGE.endUserId,
      transactionOperationStatus: 'Charged',
      ecocashReference: 'MP1',
    })).charge(CHARGE);
    expect(chargedWithoutCode).toEqual({ kind: 'uncertain', reason: 'invalid_response' });
    const pendingWithoutIdentity = await client(async () => jsonResponse({
      transactionOperationStatus: 'PENDING SUBSCRIBER VALIDATION',
    })).charge(CHARGE);
    expect(pendingWithoutIdentity).toEqual({ kind: 'uncertain', reason: 'invalid_response' });
    const failedWithoutCode = await client(async () => jsonResponse({
      clientCorrelator: CHARGE.clientCorrelator,
      referenceCode: CHARGE.referenceCode,
      endUserId: CHARGE.endUserId,
      transactionOperationStatus: 'FAILED',
      ecocashReference: 'MP261201.1125.T5314742',
    })).charge(CHARGE);
    expect(failedWithoutCode).toEqual({ kind: 'uncertain', reason: 'invalid_response' });
    const failedWithNumericCode = await client(async () => jsonResponse({
      clientCorrelator: CHARGE.clientCorrelator,
      referenceCode: CHARGE.referenceCode,
      endUserId: CHARGE.endUserId,
      transactionOperationStatus: 'FAILED',
      responseCode: '00',
      ecocashReference: 'MP261201.1125.T5314742',
    })).charge(CHARGE);
    expect(failedWithNumericCode.kind).toBe('failed');
    if (failedWithNumericCode.kind === 'failed') {
      expect(failedWithNumericCode.transaction.responseCode).toBe('00');
      expect(failedWithNumericCode.transaction.transactionOperationStatus).toBe('FAILED');
    }
    const chargedWithFailedCode = await client(async () => jsonResponse({
      clientCorrelator: CHARGE.clientCorrelator,
      referenceCode: CHARGE.referenceCode,
      endUserId: CHARGE.endUserId,
      transactionOperationStatus: 'Charged',
      responseCode: 'FAILED',
      ecocashReference: 'MP1',
    })).charge(CHARGE);
    expect(chargedWithFailedCode).toEqual({ kind: 'uncertain', reason: 'invalid_response' });
  });

  it('does not call a non-sandbox host', async () => {
    let called = false;
    const provider = new HttpEcocashPaymentProvider(async () => {
      called = true;
      return jsonResponse({});
    }, { log: () => undefined }, { ...CONFIG, baseUrl: 'https://pay.example.com' });
    await expect(provider.charge(CHARGE)).rejects.toThrow('EcoCash sandbox origin is required');
    expect(called).toBe(false);
  });
});

function client(fetchImpl: (url: string, init: RequestInit) => Promise<Response>): HttpEcocashPaymentProvider {
  return new HttpEcocashPaymentProvider(fetchImpl, { log: () => undefined }, CONFIG);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
