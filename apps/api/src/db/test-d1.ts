/// <reference types="node" />

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

interface ExtendedStatementSync extends StatementSync {
  setReturnArrays?(enabled: boolean): void;
  columns?(): ReadonlyArray<{ readonly name: string }>;
}

interface RawExecutionOutput {
  columnNames: string[];
  rows: unknown[][];
}

function normalizeSqlParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return JSON.stringify(value);
}

function toPlainObject(record: Record<string, unknown>): Record<string, unknown> {
  return { ...record };
}

function hasResultColumns(stmt: ExtendedStatementSync, query: string): boolean {
  if (typeof stmt.columns === 'function') {
    return stmt.columns().length > 0;
  }
  const trimmed = query.trimStart().toUpperCase();
  return (
    trimmed.startsWith('SELECT') ||
    trimmed.startsWith('WITH') ||
    trimmed.startsWith('PRAGMA') ||
    trimmed.startsWith('EXPLAIN') ||
    /\bRETURNING\b/i.test(query)
  );
}

function createMeta(
  startedAtMs: number,
  changes: number,
  lastRowId: number,
  rowsRead: number,
): D1Meta & Record<string, unknown> {
  return {
    duration: Math.max(0, Date.now() - startedAtMs),
    size_after: 0,
    rows_read: rowsRead,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

class SqliteD1PreparedStatement implements D1PreparedStatement {
  private readonly sqlite: DatabaseSync;
  private readonly query: string;
  private readonly params: readonly SQLInputValue[];

  constructor(sqlite: DatabaseSync, query: string, params: readonly SQLInputValue[] = []) {
    this.sqlite = sqlite;
    this.query = query;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.sqlite, this.query, values.map(normalizeSqlParam));
  }

  async first<T = unknown>(colName: string): Promise<T | null>;
  async first<T = Record<string, unknown>>(): Promise<T | null>;
  async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.sqlite.prepare(this.query);
    const row = stmt.get(...this.params);
    if (row === undefined) {
      return null;
    }
    const plain = toPlainObject(row);
    if (colName !== undefined) {
      if (!(colName in plain)) {
        throw new Error(`D1_COLUMN_NOTFOUND: Column "${colName}" not found in result set`);
      }
      const value = plain[colName];
      return (value === undefined ? null : value) as T | null;
    }
    return plain as T;
  }

  executeAllSync<T = Record<string, unknown>>(): D1Result<T> {
    const startedAt = Date.now();
    const stmt = this.sqlite.prepare(this.query) as ExtendedStatementSync;

    if (hasResultColumns(stmt, this.query)) {
      const rows = stmt.all(...this.params).map((row) => toPlainObject(row) as T);
      const isDmlReturning = /\bRETURNING\b/i.test(this.query);
      const changes = isDmlReturning ? rows.length : 0;
      return {
        results: rows,
        success: true,
        meta: createMeta(startedAt, changes, 0, rows.length),
      };
    }

    const result = stmt.run(...this.params);
    const changes = Number(result.changes);
    const lastRowId = Number(result.lastInsertRowid);
    return {
      results: [],
      success: true,
      meta: createMeta(startedAt, changes, lastRowId, 0),
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeAllSync<T>();
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeAllSync<T>();
  }

  private executeRawSync(): RawExecutionOutput {
    const stmt = this.sqlite.prepare(this.query) as ExtendedStatementSync;
    const declaredColumns =
      typeof stmt.columns === 'function' ? stmt.columns().map((column) => column.name) : null;

    if (typeof stmt.setReturnArrays === 'function') {
      stmt.setReturnArrays(true);
    }

    const rawEntries: readonly unknown[] = stmt.all(...this.params);
    const rows: unknown[][] = [];
    let inferredColumns: string[] | null = null;

    for (const entry of rawEntries) {
      if (Array.isArray(entry)) {
        rows.push(entry);
      } else if (entry !== null && typeof entry === 'object') {
        if (inferredColumns === null) {
          inferredColumns = Object.keys(entry);
        }
        rows.push(Object.values(entry));
      }
    }

    return {
      columnNames: declaredColumns ?? inferredColumns ?? [],
      rows,
    };
  }

  async raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  async raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<[string[], ...T[]] | T[]> {
    const { columnNames, rows } = this.executeRawSync();
    if (options?.columnNames === true) {
      return [columnNames, ...(rows as T[])];
    }
    return rows as T[];
  }
}

export interface TestD1Database extends D1Database {
  readonly sqlite: DatabaseSync;
  close(): void;
}

class SqliteD1Database implements TestD1Database {
  readonly sqlite: DatabaseSync;
  private inTransaction = false;

  constructor(sqlite: DatabaseSync) {
    this.sqlite = sqlite;
  }

  prepare(query: string): D1PreparedStatement {
    return new SqliteD1PreparedStatement(this.sqlite, query);
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    if (statements.length === 0) {
      return [];
    }

    const manageTransaction = !this.inTransaction;
    if (manageTransaction) {
      this.sqlite.exec('BEGIN');
      this.inTransaction = true;
    }

    try {
      const results: D1Result<T>[] = [];
      for (const statement of statements) {
        if (statement instanceof SqliteD1PreparedStatement) {
          results.push(statement.executeAllSync<T>());
        } else {
          results.push(await statement.all<T>());
        }
      }
      if (manageTransaction) {
        this.sqlite.exec('COMMIT');
        this.inTransaction = false;
      }
      return results;
    } catch (error) {
      if (manageTransaction && this.inTransaction) {
        try {
          this.sqlite.exec('ROLLBACK');
        } finally {
          this.inTransaction = false;
        }
      }
      throw error;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    const startedAt = Date.now();
    this.sqlite.exec(query);
    const statementCount = query
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.length > 0).length;
    return {
      count: statementCount,
      duration: Math.max(0, Date.now() - startedAt),
    };
  }

  async dump(): Promise<ArrayBuffer> {
    throw new Error('D1 dump() is not supported by the in-memory node:sqlite test shim');
  }

  withSession(_constraintOrBookmark?: string): D1DatabaseSession {
    return {
      prepare: (query: string) => this.prepare(query),
      batch: <T = unknown>(statements: D1PreparedStatement[]) => this.batch<T>(statements),
      getBookmark: () => null,
    };
  }

  close(): void {
    this.sqlite.close();
  }
}

function getMigrationsDirectory(): string {
  const currentFile = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(currentFile), '../../drizzle');
}

export interface CreateTestD1Options {
  /** Whether to run all SQL migrations in `apps/api/drizzle/*.sql` automatically (default: true). */
  applyMigrations?: boolean;
}

/**
 * Creates an in-memory D1Database-compatible SQLite database powered by Node's built-in
 * `node:sqlite` (`DatabaseSync`), with foreign keys enabled and all SQL migrations applied.
 */
export function createTestD1(options: CreateTestD1Options = {}): TestD1Database {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  const applyMigrations = options.applyMigrations ?? true;
  if (applyMigrations) {
    const migrationsDir = getMigrationsDirectory();
    const sqlFiles = fs
      .readdirSync(migrationsDir)
      .filter((fileName) => fileName.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of sqlFiles) {
      const sql = fs.readFileSync(path.join(migrationsDir, fileName), 'utf8');
      sqlite.exec(sql);
    }
  }

  return new SqliteD1Database(sqlite);
}
