import { assessPassword } from '../systems/PasswordStrength';

export function setupPasswordField(
  input: HTMLInputElement | null,
  strengthPanel: HTMLElement | null,
  visibilityButton: HTMLButtonElement | null
): void {
  if (input && strengthPanel) {
    const label = strengthPanel.querySelector<HTMLElement>('.password-strength-label');
    input.addEventListener('input', () => {
      const password = input.value;
      const assessment = assessPassword(password);
      const strength = password ? assessment.strength : 'empty';
      strengthPanel.dataset.strength = strength;

      if (!label) return;
      if (!password) {
        label.textContent = 'Use a letter, number, and symbol';
      } else if (assessment.strength === 'weak') {
        label.textContent = 'Weak · Add 8+ characters, a letter, a number, and a symbol';
      } else if (assessment.strength === 'good') {
        label.textContent = 'Good · Meets the password requirements';
      } else {
        label.textContent = 'Strong · Excellent password';
      }
    });
  }

  if (input && visibilityButton) {
    visibilityButton.addEventListener('click', () => {
      const isVisible = input.type === 'text';
      input.type = isVisible ? 'password' : 'text';
      visibilityButton.setAttribute('aria-pressed', String(!isVisible));
      visibilityButton.setAttribute('aria-label', isVisible ? 'Show password' : 'Hide password');
    });
  }
}
