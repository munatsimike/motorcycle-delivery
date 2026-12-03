import { Injectable } from '@nestjs/common';
import { TwilioVerifyClient } from './twilio-verify.client.js';
import { readWhatsAppVerificationConfig } from './whatsapp-verification.js';

export type PhoneVerificationContext = {
  challengeId: string;
  phone: string;
  purpose: string;
  codeHash: string | null;
  verificationSid?: string | null;
};

export type PhoneVerificationSendResult = {
  sid: string;
  codeHash?: string;
  /** Provider date_created. Absent when the response did not include one. */
  generatedAt?: Date | null;
};

export abstract class PhoneVerificationProvider {
  abstract send(phone: string, context?: PhoneVerificationContext): Promise<PhoneVerificationSendResult>;
  abstract check(phone: string, code: string, context?: PhoneVerificationContext): Promise<boolean>;
}

@Injectable()
// The WhatsApp provider must not print verification codes. Local codes are logged
// only by DevOtpVerificationProvider, and only after the local-development checks.
export class TwilioWhatsAppVerificationProvider extends PhoneVerificationProvider {
  constructor(private readonly twilio: TwilioVerifyClient) {
    super();
  }

  async send(phone: string): Promise<PhoneVerificationSendResult> {
    const config = readWhatsAppVerificationConfig();
    const started = await this.twilio.startVerification(phone, { channel: 'whatsapp', serviceSid: config.serviceSid });
    return { sid: started.sid, generatedAt: started.generatedAt };
  }

  check(phone: string, code: string, context?: PhoneVerificationContext): Promise<boolean> {
    const config = readWhatsAppVerificationConfig();
    return this.twilio.checkVerification(phone, code, {
      channel: 'whatsapp',
      serviceSid: config.serviceSid,
      verificationSid: context?.verificationSid ?? undefined,
    });
  }
}
