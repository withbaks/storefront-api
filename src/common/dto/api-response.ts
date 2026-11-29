import { HttpStatus } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ApiSuccessResponseDto<T = unknown> {
  @ApiProperty({ example: 200 })
  statusCode!: number;

  @ApiProperty({ example: true })
  success!: true;

  @ApiProperty({ example: 'Success' })
  message!: string;

  @ApiPropertyOptional()
  data?: T;

  @ApiProperty({ example: '2026-09-04T12:00:00.000Z' })
  timestamp!: string;

  @ApiPropertyOptional({ description: 'Request correlation id' })
  requestId?: string;

  @ApiPropertyOptional({ description: 'Pagination / list metadata when applicable' })
  meta?: Record<string, unknown>;
}

export class ApiErrorResponseDto {
  @ApiProperty({ example: 400 })
  statusCode!: number;

  @ApiProperty({ example: false })
  success!: false;

  @ApiProperty({ example: 'An error occurred' })
  message!: string;

  @ApiPropertyOptional()
  errors?: unknown;

  @ApiPropertyOptional({ example: 'VALIDATION_ERROR' })
  code?: string;

  @ApiProperty({ example: '2026-09-04T12:00:00.000Z' })
  timestamp!: string;

  @ApiPropertyOptional()
  requestId?: string;
}

export class ApiResponse {
  static success<T>(
    data: T,
    message = 'Success',
    statusCode: number = HttpStatus.OK,
    extras?: { requestId?: string; meta?: Record<string, unknown> },
  ) {
    return {
      statusCode,
      success: true as const,
      message,
      data,
      timestamp: new Date().toISOString(),
      ...(extras?.requestId ? { requestId: extras.requestId } : {}),
      ...(extras?.meta ? { meta: extras.meta } : {}),
    };
  }

  static created<T>(
    data: T,
    message = 'Resource created',
    extras?: { requestId?: string; meta?: Record<string, unknown> },
  ) {
    return this.success(data, message, HttpStatus.CREATED, extras);
  }

  static noContent(message = 'No content', extras?: { requestId?: string }) {
    return {
      statusCode: HttpStatus.NO_CONTENT,
      success: true as const,
      message,
      data: null,
      timestamp: new Date().toISOString(),
      ...(extras?.requestId ? { requestId: extras.requestId } : {}),
    };
  }

  static error(
    message = 'An error occurred',
    statusCode: number = HttpStatus.BAD_REQUEST,
    errors?: unknown,
    extras?: { requestId?: string; code?: string },
  ) {
    return {
      statusCode,
      success: false as const,
      message,
      ...(errors !== undefined ? { errors } : {}),
      ...(extras?.code ? { code: extras.code } : {}),
      timestamp: new Date().toISOString(),
      ...(extras?.requestId ? { requestId: extras.requestId } : {}),
    };
  }

  static unauthorized(message = 'Unauthorized', extras?: { requestId?: string }) {
    return this.error(message, HttpStatus.UNAUTHORIZED, undefined, {
      ...extras,
      code: 'UNAUTHORIZED',
    });
  }

  static forbidden(message = 'Forbidden', extras?: { requestId?: string }) {
    return this.error(message, HttpStatus.FORBIDDEN, undefined, {
      ...extras,
      code: 'FORBIDDEN',
    });
  }

  static notFound(message = 'Not Found', extras?: { requestId?: string }) {
    return this.error(message, HttpStatus.NOT_FOUND, undefined, {
      ...extras,
      code: 'NOT_FOUND',
    });
  }

  static serverError(message = 'Internal Server Error', extras?: { requestId?: string }) {
    return this.error(message, HttpStatus.INTERNAL_SERVER_ERROR, undefined, {
      ...extras,
      code: 'INTERNAL_ERROR',
    });
  }
}

/** Marker for controllers that already return a full ApiResponse body. */
export const API_RESPONSE_WRAPPED = Symbol('API_RESPONSE_WRAPPED');

export function isApiResponseShape(value: unknown): value is {
  statusCode: number;
  success: boolean;
  message: string;
  timestamp: string;
} {
  return (
    !!value &&
    typeof value === 'object' &&
    'statusCode' in value &&
    'success' in value &&
    'message' in value &&
    'timestamp' in value
  );
}
