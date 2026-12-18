import { Body, Controller, Headers, HttpCode, Post, Req, UnauthorizedException, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { RefreshBody, SessionResponse } from '../openapi/schemas.js';
import { AccessTokenService, readBearerToken } from './access-token.service.js';
import {
  CSRF_HEADER,
  browserClientRequested,
  browserRefreshCookieEnabled,
  clearBrowserSessionCookies,
  presentedBrowserRefresh,
  requestIsSecure,
} from './browser-refresh-cookie.js';
import { BrowserRefreshCookieInterceptor } from './browser-refresh-cookie.interceptor.js';
import { SessionService } from './session.service.js';

@ApiTags('Sessions')
@Controller('auth/session')
@UseInterceptors(BrowserRefreshCookieInterceptor)
export class SessionController {
  constructor(
    private readonly sessions: SessionService,
    private readonly accessTokens: AccessTokenService,
  ) {}

  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate the refresh token and issue a new session' })
  @ApiBody({ type: RefreshBody })
  @ApiOkResponse({ type: SessionResponse })
  @ApiUnauthorizedResponse({ description: 'Authentication failed' })
  refresh(@Req() request: Request, @Body() body: unknown) {
    const decision = presentedBrowserRefresh({
      enabled: browserRefreshCookieEnabled(),
      clientHeader: request.header('x-riders-client'),
      secure: requestIsSecure(request),
      cookieHeader: request.header('cookie'),
      csrfHeader: request.header(CSRF_HEADER),
      bodyToken: presentedRefreshToken(body),
    });
    if ('error' in decision) throw new UnauthorizedException('Authentication failed');
    return this.sessions.refresh(decision.token);
  }

  @Post('logout')
  @HttpCode(204)
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Revoke the current session' })
  @ApiNoContentResponse({ description: 'The presented session was revoked. An expired access token is still accepted.' })
  @ApiUnauthorizedResponse({ description: 'Authentication failed' })
  async logout(@Req() request: Request, @Headers('authorization') authorization?: string | string[]) {
    this.clearBrowserCookies(request);
    const claims = this.accessTokens.verify(readBearerToken(singleHeader(authorization)), new Date(), {
      ignoreExpiration: true,
    });
    await this.sessions.revokeCurrent(claims.sid, claims.sub);
  }

  @Post('logout-all')
  @HttpCode(204)
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Revoke every active session for the signed-in user' })
  @ApiNoContentResponse({ description: 'Every active session for the user was revoked.' })
  @ApiUnauthorizedResponse({ description: 'Authentication failed' })
  async logoutAll(@Req() request: Request, @Headers('authorization') authorization?: string | string[]) {
    this.clearBrowserCookies(request);
    const claims = this.accessTokens.verify(readBearerToken(singleHeader(authorization)), new Date(), {
      ignoreExpiration: true,
    });
    await this.sessions.revokeAllCurrent(claims.sid, claims.sub);
  }

  private browserCookieRequest(request: Request): boolean {
    return browserRefreshCookieEnabled()
      && browserClientRequested(request.header('x-riders-client'))
      && requestIsSecure(request);
  }

  private clearBrowserCookies(request: Request): void {
    if (!this.browserCookieRequest(request)) return;
    const response = request.res;
    if (!response) return;
    for (const cookie of clearBrowserSessionCookies(true)) response.append('Set-Cookie', cookie);
  }
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function presentedRefreshToken(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const token = (body as Record<string, unknown>).refreshToken;
  return typeof token === 'string' && token.length > 0 ? token : null;
}
