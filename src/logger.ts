// Minimal structured JSON logger. One line per event on stdout/stderr so the
// Reserved VM's log drain can parse it. No dependency on a logging library.

type Level = "debug" | "info" | "warn" | "error";

const LEVEL_RANK: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const threshold = (): number => {
  const env = (process.env.LOG_LEVEL ?? "info").toLowerCase() as Level;
  return LEVEL_RANK[env] ?? LEVEL_RANK.info;
};

export type Fields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
  child(bindings: Fields): Logger;
}

const write = (level: Level, bindings: Fields, msg: string, fields?: Fields): void => {
  if (LEVEL_RANK[level] < threshold()) return;
  const record = {
    level,
    msg,
    time: new Date().toISOString(),
    ...bindings,
    ...fields,
  };
  const line = JSON.stringify(record, (_k, v) =>
    typeof v === "bigint" ? v.toString() : v,
  );
  if (level === "error" || level === "warn") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
};

export const makeLogger = (bindings: Fields = {}): Logger => ({
  debug: (msg, fields) => write("debug", bindings, msg, fields),
  info: (msg, fields) => write("info", bindings, msg, fields),
  warn: (msg, fields) => write("warn", bindings, msg, fields),
  error: (msg, fields) => write("error", bindings, msg, fields),
  child: (extra) => makeLogger({ ...bindings, ...extra }),
});

export const rootLogger: Logger = makeLogger({ service: "textlit" });
