import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { map, type Observable } from 'rxjs';
import {
  BROWSER_CLIENT_HEADER,
  browserClientRequested,
  browserRefreshCookieEnabled,
  requestIsSecure,
  sealBrowserSession,
} from './browser-refresh-cookie.js';
import type { AuthTokens } from './session.service.js';

@Injectable()
export class BrowserRefreshCookieInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    return next.handle().pipe(map((body: unknown) => sealIfBrowserSession(request, response, body)));
  }
}

export function sealIfBrowserSession(request: Request, response: Response, body: unknown): unknown {
    if (!browserRefreshCookieEnabled() || !browserClientRequested(request.header(BROWSER_CLIENT_HEADER))) {
    return body;
  }
  if (!isSessionBody(body) || !requestIsSecure(request)) return body;
  const sealed = sealBrowserSession(body, true);
  for (const cookie of sealed.cookies) response.append('Set-Cookie', cookie);
  return sealed.body;
}

function isSessionBody(body: unknown): body is AuthTokens {
  if (typeof body !== 'object' || body === null) return false;
  const record = body as Record<string, unknown>;
  return typeof record.refreshToken === 'string'
    && typeof record.accessToken === 'string'
    && typeof record.refreshTokenExpiresAt === 'string';
}
