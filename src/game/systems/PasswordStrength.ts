export type PasswordStrength = 'weak' | 'good' | 'strong';

export interface PasswordAssessment {
  strength: PasswordStrength;
  meetsRequirements: boolean;
}

export const PASSWORD_REQUIREMENTS_MESSAGE =
  'Use at least 8 characters, including a letter, a number, and a symbol.';

export function assessPassword(password: string): PasswordAssessment {
  const hasMinimumLength = password.length >= 8;
  const hasLetter = /\p{L}/u.test(password);
  const hasNumber = /\p{N}/u.test(password);
  const hasSymbol = /[^\p{L}\p{N}\s]/u.test(password);
  const meetsRequirements = hasMinimumLength && hasLetter && hasNumber && hasSymbol;

  if (!meetsRequirements) return { strength: 'weak', meetsRequirements: false };

  const hasUppercase = /[A-Z]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const strength =
    password.length >= 12 && hasUppercase && hasLowercase ? 'strong' : 'good';

  return { strength, meetsRequirements: true };
}
