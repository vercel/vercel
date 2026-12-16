/** Whether a remote value is one literal word, safe to repeat in a command. */
export function isLiteralSelector(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
}

/** Use remote selectors in shell examples only when they are one literal word. */
export function formatHelpSelector(value: string, placeholder: string): string {
  return isLiteralSelector(value) ? value : placeholder;
}
