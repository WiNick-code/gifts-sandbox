// Минимальные типы драйвера PostgreSQL: модуль использует только Pool и query.
// Полные @types/pg не нужны — сервис держит одну зависимость (pg) и ничего больше.
declare module 'pg' {
  export interface QueryResult<T = Record<string, unknown>> {
    rows: T[];
    rowCount: number | null;
  }
  export interface PoolClient {
    query(text: string, values?: unknown[]): Promise<QueryResult>;
    release(): void;
  }
  export class Pool {
    constructor(config?: { connectionString?: string; options?: string; max?: number });
    query(text: string, values?: unknown[]): Promise<QueryResult>;
    connect(): Promise<PoolClient>;
    on(event: string, listener: (error: Error) => void): void;
    end(): Promise<void>;
  }
  const pg: { Pool: typeof Pool };
  export default pg;
}
