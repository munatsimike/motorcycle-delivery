import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { readBearerToken } from './access-token.service.js';
import { readRegistrationProof, type RegistrationProofClaims } from './registration-proof.js';

export type RegistrationProofRequest = {
  headers?: { authorization?: string | string[] };
  registrationProof?: RegistrationProofClaims;
};

@Injectable()
export class RegistrationProofGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<RegistrationProofRequest>();
    const header = request.headers?.authorization;
    request.registrationProof = readRegistrationProof(readBearerToken(typeof header === 'string' ? header : undefined));
    return true;
  }
}
