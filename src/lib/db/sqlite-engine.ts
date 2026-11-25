// Which SQLite implementation backs the server/relay, decided at runtime.
//
// WHY THIS EXISTS: `better-sqlite3` is a NATIVE module, and it is the only one
// left anywhere in the relay's dependency tree. On Android that is fatal — the
// Next standalone bundle traces in a prebuilt `better_sqlite3.node` compiled for
// the BUILD machine, which cannot load on an ARM phone, and cross-compiling it
// per ABI is a build system we do not want to own. Node's built-in `node:sqlite`
// is the same engine with no native module to ship.
//
// It cannot simply replace better-sqlite3 everywhere, because the three runtimes
// this code has to serve are not on the same Node:
//
//   Android (nodejs-mobile, Node 24)  node:sqlite is stable        -> used
//   Docker  (node:22-bookworm-slim)   node:sqlite needs a flag     -> fallback
//   dev     (Node 22 on Windows)      node:sqlite needs a flag     -> fallback
//
// So the engine is chosen by capability, not by platform, and the existing
// deployment keeps the exact engine it runs today. `process.getBuiltinModule`
// is the right probe: synchronous (createDb is), it returns `undefined` rather
// than throwing when the module is behind a flag, and unlike `require()` it is
// invisible to bundlers so nothing tries to resolve a builtin at build time.
//
// To drop better-sqlite3 entirely, move Docker and dev to Node 24 (or pass
// `NODE_OPTIONS=--experimental-sqlite`, which is permitted) — this file then
// always takes the first branch and the dependency can go.
import type Database from "better-sqlite3";
import { createRequire } from "node:module";

/** The surface the whole codebase actually uses — verified: `prepare`, `exec`,
 *  `pragma`, `transaction`, `close`, and nothing else. Kept as better-sqlite3's
 *  type so no call site has to change. */
export type SqliteDatabase = Database.Database;

type NodeSqlite = {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): unknown;
    exec(sql: string): void;
    close(): void;
  };
};

function builtinSqlite(): NodeSqlite | undefined {
  // Optional-call: `getBuiltinModule` itself only exists from Node 22.3.
  return process.getBuiltinModule?.("node:sqlite") as NodeSqlite | undefined;
}

/** Which engine this process ended up on. Surfaced for diagnostics — with no
 *  server logs on a phone, "which SQLite am I even running" must be answerable. */
export function sqliteEngineName(): "node:sqlite" | "better-sqlite3" {
  return builtinSqlite() ? "node:sqlite" : "better-sqlite3";
}

/** Open a database with the best available engine.
 *  `":memory:"` is a valid path and is what the ephemeral relay uses. */
export function openDatabase(path: string): SqliteDatabase {
  const builtin = builtinSqlite();
  if (builtin) return adaptNodeSqlite(new builtin.DatabaseSync(path));
  return new (loadBetterSqlite3())(path);
}

/** Resolve better-sqlite3 synchronously from whichever module system this file
 *  ended up compiled into. A bare `require` is undefined in a real ESM module
 *  (`npm test` runs through tsx, Next bundles to CJS — the two disagree), so
 *  fall back to building one rooted at the project, which is where
 *  node_modules lives. Only reached on the fallback engine; the Android build
 *  never gets here. */
function loadBetterSqlite3(): typeof Database {
  const req =
    typeof require === "function"
      ? require
      : createRequire(`${process.cwd()}/package.json`);
  return req("better-sqlite3") as typeof Database;
}

// ---------------------------------------------------------------------------
// The adapter. `node:sqlite` already matches better-sqlite3 on prepare/exec/
// close and on statement get/all/run (including the `{ changes, lastInsertRowid }`
// result shape and positional `?` binding), so only two methods need writing.
// ---------------------------------------------------------------------------
type RawDb = InstanceType<NodeSqlite["DatabaseSync"]>;

function adaptNodeSqlite(raw: RawDb): SqliteDatabase {
  let depth = 0;

  const api = {
    prepare: (sql: string) => raw.prepare(sql),
    exec: (sql: string) => raw.exec(sql),
    close: () => raw.close(),

    /** better-sqlite3's `.pragma()`, which `node:sqlite` has no equivalent for.
     *  An `=` means set (returns nothing useful); otherwise it is a read, and
     *  `{ simple: true }` asks for the bare first value — the form the migration
     *  code uses for `user_version`. */
    pragma(sql: string, opts?: { simple?: boolean }): unknown {
      if (sql.includes("=")) {
        raw.exec(`PRAGMA ${sql}`);
        return [];
      }
      const stmt = raw.prepare(`PRAGMA ${sql}`) as { all(): Record<string, unknown>[] };
      const rows = stmt.all();
      if (!opts?.simple) return rows;
      return rows.length ? Object.values(rows[0])[0] : undefined;
    },

    /** better-sqlite3's `.transaction()`.
     *
     *  SAVEPOINTs rather than BEGIN/COMMIT because this codebase NESTS them —
     *  `queries.ts` wraps a caller-supplied function that may itself transact,
     *  and a nested BEGIN is an error in SQLite. A savepoint also makes the
     *  inner rollback local, which is the behaviour better-sqlite3 gives and
     *  what the callers were written against. */
    transaction<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
      return (...args: A): R => {
        const name = `de_sp_${depth++}`;
        raw.exec(`SAVEPOINT ${name}`);
        try {
          const out = fn(...args);
          raw.exec(`RELEASE ${name}`);
          return out;
        } catch (e) {
          // ROLLBACK TO leaves the savepoint defined, so it still needs releasing;
          // skipping that leaks a savepoint per failed transaction.
          raw.exec(`ROLLBACK TO ${name}`);
          raw.exec(`RELEASE ${name}`);
          throw e;
        } finally {
          depth--;
        }
      };
    },
  };

  // The cast is the point of the adapter: callers keep better-sqlite3's type
  // while the object above is all they ever touch.
  return api as unknown as SqliteDatabase;
}
