const SENSITIVE_KEY_PATTERN =
  /(password|passcode|token|secret|service_role|authorization|apikey|api_key|cookie|credential|private_key)/i;

const REDACTED = '[REDACTED]';

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[MAX_DEPTH]';
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    if (/^bearer\s+/i.test(value) || /^eyJ[A-Za-z0-9_-]+\./.test(value)) {
      return REDACTED;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
    };
  }
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        output[key] = REDACTED;
      } else {
        output[key] = redactSensitiveData(entry, depth + 1);
      }
    }
    return output;
  }
  return value;
}

export type LogLevel = 'info' | 'warn' | 'error';

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  module: string;
  event: string;
  data?: unknown;
}

export function createLogEntry(
  level: LogLevel,
  module: string,
  event: string,
  data?: Record<string, unknown>,
): StructuredLogEntry {
  return {
    timestamp: new Date().toISOString(),
    level,
    module,
    event,
    ...(data ? { data: redactSensitiveData(data) } : {}),
  };
}

export const logger = {
  info(module: string, event: string, data?: Record<string, unknown>): void {
    const entry = createLogEntry('info', module, event, data);
    console.info(JSON.stringify(entry));
  },
  warn(module: string, event: string, data?: Record<string, unknown>): void {
    const entry = createLogEntry('warn', module, event, data);
    console.warn(JSON.stringify(entry));
  },
  error(module: string, event: string, data?: Record<string, unknown>): void {
    const entry = createLogEntry('error', module, event, data);
    console.error(JSON.stringify(entry));
  },
};
