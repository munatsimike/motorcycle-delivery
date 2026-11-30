import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import { PlacesRateLimitException } from './account-places-limit.js';

type RateLimitResponse = {
  status: (code: number) => {
    setHeader: (name: string, value: string) => {
      json: (body: unknown) => void;
    };
  };
};

@Catch(PlacesRateLimitException)
export class PlacesRateLimitFilter implements ExceptionFilter {
  catch(exception: PlacesRateLimitException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<RateLimitResponse>();
    response.status(HttpStatus.TOO_MANY_REQUESTS)
      .setHeader('Retry-After', String(exception.retryAfterSeconds))
      .json({
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        message: exception.message,
      });
  }
}
