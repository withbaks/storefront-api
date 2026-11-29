import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { Request, Response } from 'express';
import { ApiResponse, isApiResponseShape } from '../dto/api-response';

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request & { requestId?: string }>();
    const response = http.getResponse<Response>();
    const requestId = request.requestId ?? 'unknown';

    return next.handle().pipe(
      map((data) => {
        if (isApiResponseShape(data)) {
          if (!('requestId' in data) || !(data as { requestId?: string }).requestId) {
            return { ...data, requestId };
          }
          return data;
        }

        // Preserve list pagination if controller returned { data, meta }
        if (data && typeof data === 'object' && 'data' in data && 'meta' in data) {
          const wrapped = data as { data: unknown; meta: Record<string, unknown> };
          const body = ApiResponse.success(wrapped.data, 'Success', HttpStatus.OK, {
            requestId,
            meta: wrapped.meta,
          });
          response.status(body.statusCode);
          return body;
        }

        const statusCode = response.statusCode || HttpStatus.OK;
        const message =
          statusCode === HttpStatus.CREATED
            ? 'Resource created'
            : statusCode === HttpStatus.NO_CONTENT
              ? 'No content'
              : 'Success';
        const body =
          statusCode === HttpStatus.NO_CONTENT
            ? ApiResponse.noContent(message, { requestId })
            : ApiResponse.success(data, message, statusCode, { requestId });
        response.status(body.statusCode);
        return body;
      }),
    );
  }
}
