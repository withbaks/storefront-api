import { Matches, MaxLength, MinLength, IsString, Validate } from 'class-validator';
import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';

/** Very common passwords rejected even when they meet complexity rules. */
const COMMON_PASSWORDS = new Set(
  [
    'password1',
    'password123',
    'qwerty123',
    'abc12345',
    'letmein1',
    'welcome1',
    'admin123',
    'passw0rd',
    'iloveyou1',
    '12345678a',
  ].map((p) => p.toLowerCase()),
);

@ValidatorConstraint({ name: 'notCommonPassword', async: false })
export class NotCommonPasswordConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    return !COMMON_PASSWORDS.has(value.toLowerCase());
  }

  defaultMessage(): string {
    return 'Password is too common';
  }
}

/**
 * Length 8–128, at least one letter and one digit, not a common password.
 * Stronger than length-only; optional HaveIBeenPwned can be layered later.
 */
export function IsStrongPassword() {
  return applyDecorators(
    ApiProperty({
      minLength: 8,
      maxLength: 128,
      description: 'At least 8 characters with one letter and one number; not a common password',
      example: 'Str0ngP@ss!',
    }),
    IsString(),
    MinLength(8),
    MaxLength(128),
    Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
      message: 'Password must contain at least one letter and one number',
    }),
    Validate(NotCommonPasswordConstraint),
  );
}
