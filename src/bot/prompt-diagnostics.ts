import type { PiSessionContext } from "../pi-session.js";
import { getPiSessionContextKey } from "../pi-session.js";

const CONTEXT_KEY_LIMIT = 80;
const SAFE_ERROR_NAMES = new Set([
  "Error",
  "AbortError",
  "AggregateError",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);

export type SafePromptDiagnostic = {
  contextKey: string;
  errorClass: string;
  code?: string;
  status?: number;
};

/**
 * Return only allowlisted operational fields. Error messages and raw objects are
 * deliberately excluded because either may contain the prompt or request body.
 */
export function buildSafePromptDiagnostic(
  error: unknown,
  target: PiSessionContext,
): SafePromptDiagnostic {
  const record = typeof error === "object" && error !== null
    ? error as Record<string, unknown>
    : undefined;
  const rawName = error instanceof Error ? error.name : undefined;
  const errorClass = rawName && SAFE_ERROR_NAMES.has(rawName) ? rawName : "UnknownError";
  const code = typeof record?.code === "string" && /^[A-Z0-9_]{1,32}$/.test(record.code)
    ? record.code
    : undefined;
  const status = typeof record?.status === "number"
    && Number.isInteger(record.status)
    && record.status >= 100
    && record.status <= 599
    ? record.status
    : undefined;

  return {
    contextKey: getPiSessionContextKey(target).slice(0, CONTEXT_KEY_LIMIT),
    errorClass,
    ...(code === undefined ? {} : { code }),
    ...(status === undefined ? {} : { status }),
  };
}

export function logSafePromptError(
  label: string,
  error: unknown,
  target: PiSessionContext,
): void {
  console.error(label, JSON.stringify(buildSafePromptDiagnostic(error, target)));
}
