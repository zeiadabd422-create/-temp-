export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogMetadata = Record<string, unknown>;

const logLevelPriority: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

const sensitiveKeyPattern = /token|secret|password|authorization/i;
const maxMetadataDepth = 8;

function sanitize(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') {
      return value.toString();
    }

    return value;
  }

  if (depth >= maxMetadataDepth) {
    return '[MaxDepth]';
  }

  if (seen.has(value)) {
    return '[Circular]';
  }

  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, depth + 1, seen));
  }

  const safeObject: Record<string, unknown> = {};

  for (const [key, nestedValue] of Object.entries(value)) {
    safeObject[key] = sensitiveKeyPattern.test(key)
      ? '[REDACTED]'
      : sanitize(nestedValue, depth + 1, seen);
  }

  return safeObject;
}

export class Logger {
  constructor(
    private readonly minimumLevel: LogLevel = 'info',
    private readonly write: (line: string, level: LogLevel) => void = (line, level) => {
      if (level === 'error') {
        console.error(line);
      } else if (level === 'warn') {
        console.warn(line);
      } else {
        console.log(line);
      }
    }
  ) {}

  debug(message: string, metadata?: LogMetadata): void {
    this.log('debug', message, metadata);
  }

  info(message: string, metadata?: LogMetadata): void {
    this.log('info', message, metadata);
  }

  warn(message: string, metadata?: LogMetadata): void {
    this.log('warn', message, metadata);
  }

  error(message: string, metadata?: LogMetadata): void {
    this.log('error', message, metadata);
  }

  private log(level: LogLevel, message: string, metadata?: LogMetadata): void {
    if (logLevelPriority[level] < logLevelPriority[this.minimumLevel]) {
      return;
    }

    const entry: Record<string, unknown> = {
      timestamp: new Date().toISOString(),
      level,
      message
    };

    if (metadata !== undefined) {
      entry.metadata = sanitize(metadata, 0, new WeakSet<object>());
    }

    this.write(JSON.stringify(entry), level);
  }
}

export const logger = new Logger();
