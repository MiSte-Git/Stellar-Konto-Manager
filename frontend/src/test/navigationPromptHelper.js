// Testhilfe fuer die Rueckfrage des Navigationswaechters (utils/navigationGuard.js).
// mockNavigationPrompt(antwort): meldet statt des Dialogs der App eine Attrappe an, die mit
// prompt.answer antwortet (true = Trotzdem verlassen). prompt.stop() meldet sie ab.
// answered(): wartet, bis eine gestellte Rueckfrage ausgewertet ist.
import { vi } from 'vitest';
import { setNavigationPrompt } from '../utils/navigationGuard.js';

export function mockNavigationPrompt(answer = false) {
  const prompt = vi.fn(() => prompt.answer);
  prompt.answer = answer;
  prompt.stop = setNavigationPrompt(prompt);
  return prompt;
}

export async function answered() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}
