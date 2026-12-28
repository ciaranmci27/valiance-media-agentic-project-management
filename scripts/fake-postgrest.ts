/**
 * A small stand-in for Supabase's PostgREST over a pglite database, for
 * tests that run real server code with the real supabase-js client (a copy
 * of admin/scripts/fake-postgrest.ts). It serves only plain requests: rpc
 * calls; selects with eq/neq/is/gte/lte/gt/lt/in/cs (jsonb)/or and not.<op> filters,
 * order, limit and offset, exact counts (Prefer: count=exact) and embedded
 * resources found through a foreign key, or the one named after `!` (filtered by
 * `alias.column` at the top level, nested embeds unfiltered, and `!inner` keeps
 * only parents with a match); inserts, updates and
 * deletes. Accept-Profile (reads) and Content-Profile (writes and rpc) pick
 * the schema, as supabase-js's .schema() sends them; without one it is public.
 * `handle` can serve other paths (a Storage stand-in). Every request
 * runs in its own transaction as service_role with service_role claims and no
 * user, the way PostgREST runs a service-key request. With `userHeader` set, a
 * request carrying that header runs as `authenticated` with the header's value
 * as the user id instead, so row level security applies as for a signed-in
 * person's client. An `or` filter may hold `and(...)` groups. Requests are
 * serialized because pglite has one connection.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { PGlite } from "@electric-sql/pglite";

const IDENT = /^[a-z_][a-z0-9_]*$/;
const ident = (name: string) => {
  if (!IDENT.test(name)) throw new Error(`Unsupported identifier ${name}`);
  return `"${name}"`;
};

function body(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => resolve(text));
    request.on("error", reject);
  });
}

function scalar(value: unknown) {
  return value !== null && typeof value === "object" ? JSON.stringify(value) : value;
}

function filter(column: string, expression: string, params: unknown[]): string {
  if (expression.startsWith("not.")) return `NOT (${filter(column, expression.slice(4), params)})`;
  const dot = expression.indexOf(".");
  const op = expression.slice(0, dot);
  // A value with reserved characters (a timestamp inside `or`) comes double quoted.
  const value = expression.slice(dot + 1).replace(/^"(.*)"$/, "$1");
  // `col->>key` (or `col->a->>key`) filters a jsonb field as text, as PostgREST does.
  const path = /^([a-z_][a-z0-9_]*)((?:->[a-z_][a-z0-9_]*)*)->>([a-z_][a-z0-9_]*)$/.exec(column);
  const col = path
    ? `${ident(path[1])}${path[2].split('->').filter(Boolean).map((key) => `->'${key}'`).join('')}->>'${path[3]}'`
    : ident(column);
  const bind = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  switch (op) {
    case "eq":
      // Let the column parse object and list values. JSONB equality ignores whitespace and key order.
      if (/^(?:\{[\s\S]*\}|\[[\s\S]*\])$/.test(value)) return `${col} = ${bind(value)}`;
      return `${col}::text = ${bind(value)}`;
    case "neq":
      return `${col}::text <> ${bind(value)}`;
    case "gte":
      return `${col} >= ${bind(value)}`;
    case "lte":
      return `${col} <= ${bind(value)}`;
    case "gt":
      return `${col} > ${bind(value)}`;
    case "lt":
      return `${col} < ${bind(value)}`;
    case "cs": {
      // JSON for a jsonb column; a Postgres array literal ({a,b}) for an array column, as PostgREST takes both.
      let json = true;
      try { JSON.parse(value); } catch { json = false; }
      return json ? `${col} @> ${bind(value)}::jsonb` : `${col} @> ${bind(value)}`;
    }
    case "ilike":
      // PostgREST takes * as the wildcard.
      return `${col}::text ILIKE ${bind(value.replace(/\*/g, "%"))}`;
    case "like":
      return `${col}::text LIKE ${bind(value.replace(/\*/g, "%"))}`;
    case "is":
      if (value === "null") return `${col} IS NULL`;
      if (value === "true" || value === "false") return `${col} IS ${value.toUpperCase()}`;
      throw new Error(`Unsupported is.${value}`);
    case "in": {
      const items = value.replace(/^\(|\)$/g, "").split(",").filter(Boolean);
      return items.length ? `${col}::text IN (${items.map((item) => bind(item.replace(/^"|"$/g, ""))).join(", ")})` : "FALSE";
    }
    default:
      throw new Error(`Unsupported operator ${op}`);
  }
}

/** Splits a select list at top-level commas (not inside an embed's parentheses). */
function splitSelect(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** `hint` names the foreign key to join through (`alias:table!fk_name(...)`), as PostgREST allows. */
type Embed = { key: string; table: string; columns: string; inner: boolean; hint: string | null };

function parseSelect(value: string | null): { columns: string[] | null; embeds: Embed[] } {
  if (!value || value === "*") return { columns: null, embeds: [] };
  const columns: string[] = [];
  const embeds: Embed[] = [];
  for (const part of splitSelect(value)) {
    // `table!fk_name!inner(...)` names the foreign key and keeps the inner join, as PostgREST takes them together.
    const embed = /^(?:([a-z_][a-z0-9_]*):)?([a-z_][a-z0-9_]*)(?:!([a-z0-9_]+))?(?:!([a-z0-9_]+))?\(([\s\S]*)\)$/.exec(part);
    const marks = embed ? [embed[3], embed[4]].filter((mark): mark is string => !!mark) : [];
    if (embed) embeds.push({
      key: embed[1] ?? embed[2],
      table: embed[2],
      columns: embed[5].trim(),
      inner: marks.includes("inner"),
      hint: marks.find((mark) => mark !== "inner") ?? null,
    });
    else if (part === "*") columns.push("*");
    else columns.push(part);
  }
  return { columns, embeds };
}

export type ExtraHandler = (request: IncomingMessage, response: ServerResponse, url: URL) => Promise<boolean>;

/**
 * One `or` part: a plain `col.op.value`, or an `and(...)` group of them, as
 * PostgREST nests them.
 */
function orPart(part: string, params: unknown[], exists: Map<string, string>): string {
  const group = /^and\((.*)\)$/.exec(part);
  if (group) return "(" + splitSelect(group[1]).map((inner) => orPart(inner, params, exists)).join(" AND ") + ")";
  const [col, ...rest] = part.split(".");
  if (rest.join(".") === "not.is.null" && exists.has(col)) return exists.get(col)!;
  return filter(col, rest.join("."), params);
}

/** maxRows plays PostgREST's db-max-rows: no select returns more rows than this. */
export async function startFakePostgrest(db: PGlite, options: { maxRows?: number; handle?: ExtraHandler; userHeader?: string; strictColumns?: boolean; keepAliveTimeout?: number } = {}) {
  const maxRows = options.maxRows ?? 1000;
  let queue: Promise<unknown> = Promise.resolve();
  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work);
    queue = run.catch(() => undefined);
    return run;
  };

  // Array columns take JS arrays (pglite writes a Postgres array); everything
  // else that is an object goes in as JSON, the way PostgREST reads a body.
  const arrayColumns = new Map<string, Set<string>>();
  const columnValue = async (schema: string, table: string, column: string, value: unknown) => {
    if (!Array.isArray(value)) return scalar(value);
    const key = `${schema}.${table}`;
    if (!arrayColumns.has(key)) {
      const result = await db.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 AND data_type = 'ARRAY'",
        [schema, table],
      );
      arrayColumns.set(key, new Set(result.rows.map((row) => row.column_name)));
    }
    return arrayColumns.get(key)!.has(column) ? value : scalar(value);
  };

  // Like PostgREST, the request's headers are readable as request.headers.
  const asService = <T>(headers: IncomingMessage["headers"], work: () => Promise<T>) =>
    serialized(async () => {
      const header = options.userHeader ? headers[options.userHeader.toLowerCase()] : undefined;
      const user = (Array.isArray(header) ? header[0] : header) || "";
      const role = user ? "authenticated" : "service_role";
      // One call into the database, not two: every request pays for it, and a
      // suite makes thousands. Values go in as quoted literals (standard
      // strings: only a quote needs doubling).
      const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
      const config = [
        ["request.jwt.claims", JSON.stringify(user ? { role, sub: user } : { role })],
        ["request.jwt.claim.sub", user],
        ["request.jwt.claim.role", role],
        ["request.headers", JSON.stringify(headers)],
      ].map(([name, value]) => `set_config('${name}', ${literal(value)}, true)`).join(", ");
      await db.exec(`RESET ROLE; BEGIN; SET LOCAL ROLE ${role}; SELECT ${config};`);
      try {
        const result = await work();
        await db.exec("COMMIT;");
        return result;
      } catch (error) {
        await db.exec("ROLLBACK;");
        throw error;
      }
    });

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", "http://localhost");
    const send = (status: number, payload?: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { "Content-Type": "application/json", ...headers });
      response.end(payload === undefined ? "" : JSON.stringify(payload));
    };
    const fail = (error: unknown) => {
      const code = (error as { code?: string }).code ?? "P0001";
      send(code === "23505" ? 409 : 400, { code, message: (error as Error).message, details: (error as { detail?: string }).detail ?? null, hint: null });
    };
    const rest = url.pathname.replace(/^\/rest\/v1\//, "");
    // The schema the request names: Accept-Profile on a read, Content-Profile
    // on a write or rpc, as PostgREST reads them.
    const reading = request.method === "GET" || request.method === "HEAD";
    const profile = request.headers[reading ? "accept-profile" : "content-profile"];
    const schemaName = (Array.isArray(profile) ? profile[0] : profile) || "pm";

    try {
      if (options.handle && (await options.handle(request, response, url))) return;
      const schema = ident(schemaName);
      if (rest.startsWith("rpc/") && request.method === "POST") {
        const fn = rest.slice(4);
        const args = JSON.parse((await body(request)) || "{}") as Record<string, unknown>;
        // Looked up in turn too, or one lands inside another request's failed transaction.
        // A JSON array for an array-typed argument (uuid[], text[]) becomes a Postgres array, as PostgREST does.
        const argTypes = await serialized(() => db.query<{ n: string; t: string }>(
          "SELECT unnest(proargnames) AS n, unnest(proargtypes::regtype[]::text[]) AS t FROM pg_proc WHERE proname = $1 AND pronamespace = $2::regnamespace",
          [rest.slice(4), schemaName],
        ));
        const typeOf = new Map(argTypes.rows.map((row) => [row.n, row.t]));
        const params: unknown[] = [];
        const named = Object.entries(args).map(([key, value]) => {
          params.push(Array.isArray(value) && typeOf.get(key)?.endsWith("[]") ? value : scalar(value));
          return `${ident(key)} => $${params.length}`;
        });
        const call = `${schema}.${ident(fn)}(${named.join(", ")})`;
        // A set-returning function (returns table / setof) comes back as an array of rows, and one
        // that returns a table row as one JSON object, as from PostgREST.
        const shape = await serialized(() => db.query<{ s: boolean; c: boolean }>(
          "SELECT bool_or(p.proretset) AS s, bool_or(t.typtype = 'c') AS c FROM pg_proc p JOIN pg_type t ON t.oid = p.prorettype WHERE p.proname = $1 AND p.pronamespace = $2::regnamespace",
          [fn, schemaName],
        ));
        const sql = shape.rows[0]?.s
          ? `SELECT coalesce(json_agg(t), '[]'::json) AS r FROM ${call} t`
          : shape.rows[0]?.c ? `SELECT to_json(t) AS r FROM ${call} t` : `SELECT ${call} AS r`;
        const result = await asService(request.headers, () => db.query<{ r: unknown }>(sql, params));
        return send(200, result.rows[0]?.r ?? null);
      }

      const table = ident(rest);
      // strictColumns: a selected column the table lacks answers 42703, as
      // PostgREST does (by default the projection just leaves it out). On a
      // write that returns the row, the statement fails and writes nothing.
      const missingColumn = async (columns: string[] | null) => {
        if (!options.strictColumns || !columns) return null;
        const known = new Set((await db.query<{ column_name: string }>(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2", [schemaName, rest],
        )).rows.map((row) => row.column_name));
        const absent = columns.find((column) => column !== "*" && !known.has(column));
        return absent ? { code: "42703", message: `column ${rest}.${absent} does not exist`, details: null, hint: null } : null;
      };
      if ((request.method === "POST" || request.method === "PATCH") && url.searchParams.has("select")) {
        const missing = await missingColumn(parseSelect(url.searchParams.get("select")).columns);
        if (missing) return send(400, missing);
      }
      if (request.method === "GET" || request.method === "HEAD") {
        const params: unknown[] = [];
        const where: string[] = [];
        let order = "";
        let limit = maxRows;
        let offset = 0;
        const select = parseSelect(url.searchParams.get("select"));
        // `alias.column=op.value` filters an embed: its rows, or with !inner the
        // parent rows that have a match, as PostgREST does.
        const orGroups: string[][] = [];
        const embedFilters = new Map<string, Array<[string, string]>>();
        for (const [key, value] of url.searchParams) {
          if (key === "select") continue;
          const dot = key.indexOf(".");
          if (dot > 0 && select.embeds.some((embed) => embed.key === key.slice(0, dot))) {
            const list = embedFilters.get(key.slice(0, dot)) ?? [];
            list.push([key.slice(dot + 1), value]);
            embedFilters.set(key.slice(0, dot), list);
            continue;
          }
          else if (key === "order")
            order =
              " ORDER BY " +
              value
                .split(",")
                .map((part) => {
                  const [col, dir] = part.split(".");
                  return `${ident(col)} ${dir === "desc" ? "DESC" : "ASC"}`;
                })
                .join(", ");
          else if (key === "limit") limit = Math.min(maxRows, Number(value));
          else if (key === "offset") offset = Number(value);
          else if (key === "or") {
            // Split at top-level commas: `col.not.in.(a,b)` keeps its list.
            const parts = splitSelect(value.replace(/^\(|\)$/g, ""));
            orGroups.push(parts);
          } else where.push(filter(key, value, params));
        }
        // strictColumns: a selected column the table lacks answers 42703, as
        // PostgREST does (by default the projection just leaves it out).
        const missing = await missingColumn(select.columns);
        if (missing) return send(400, missing);
        const counted = (request.headers.prefer ?? "").includes("count=exact");
        const { rows, total } = await asService(request.headers, async () => {
          const fk = async (from: string, to: string, name: string | null) =>
            (await db.query<{ from_col: string; to_col: string }>(
              `SELECT a.attname AS from_col, af.attname AS to_col FROM pg_constraint c
               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
               JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = c.confkey[1]
               WHERE c.contype = 'f' AND c.conrelid = $1::regclass AND c.confrelid = $2::regclass${name ? " AND c.conname = $3" : ""} LIMIT 1`,
              [`${schema}.${ident(from)}`, `${schema}.${ident(to)}`, ...(name ? [name] : [])],
            )).rows[0];
          type Join = { childCol: string; parentCol: string; many: boolean };
          // How an embed joins its parent: the child column and the parent column it matches.
          const relation = async (parent: string, embed: Embed): Promise<Join> => {
            const many = await fk(embed.table, parent, embed.hint);
            const one = many ? undefined : await fk(parent, embed.table, embed.hint);
            if (!many && !one) throw new Error(`No relationship between ${parent} and ${embed.table}`);
            return many
              ? { childCol: many.from_col, parentCol: many.to_col, many: true }
              : { childCol: one!.to_col, parentCol: one!.from_col, many: false };
          };
          // Fills each row's embeds, and theirs in turn (nested embeds, unfiltered below the top level).
          const attach = async (parent: string, parentRows: Record<string, unknown>[], embeds: Embed[], joinsOf: Map<string, Join>,
            filtersOf: Map<string, Array<[string, string]>>) => {
            for (const embed of embeds) {
              const join = joinsOf.get(embed.key) ?? await relation(parent, embed);
              const sub = parseSelect(embed.columns === "*" ? null : embed.columns);
              const subJoins = new Map<string, Join>();
              for (const nested of sub.embeds) subJoins.set(nested.key, await relation(embed.table, nested));
              for (const row of parentRows) {
                const value = row[join.parentCol];
                if (value == null) { row[embed.key] = join.many ? [] : null; continue; }
                const childParams: unknown[] = [String(value)];
                const conditions = (filtersOf.get(embed.key) ?? []).map(([column, expression]) => filter(column, expression, childParams));
                const childRows = (await db.query<Record<string, unknown>>(`SELECT * FROM ${schema}.${ident(embed.table)} WHERE ${ident(join.childCol)}::text = $1${
                  conditions.map((condition) => ` AND ${condition}`).join("")}`, childParams)).rows;
                await attach(embed.table, childRows, sub.embeds, subJoins, new Map());
                const shown = sub.columns === null || sub.columns.includes("*")
                  ? childRows
                  : childRows.map((child) => {
                      const out: Record<string, unknown> = {};
                      for (const column of sub.columns ?? []) out[column] = child[ident(column).slice(1, -1)];
                      for (const nested of sub.embeds) out[nested.key] = child[nested.key];
                      return out;
                    });
                row[embed.key] = join.many ? shown : shown[0] ?? null;
              }
            }
          };
          const joins = new Map<string, Join>();
          const exists = new Map<string, string>();
          for (const embed of select.embeds) {
            // A self-reference named by its column embeds the referenced parent.
            if (!embed.hint && embed.table.endsWith("_id")) {
              const key = await fk(rest, rest, null);
              if (key?.from_col === embed.table) {
                embed.table = rest;
                joins.set(embed.key, { childCol: key.to_col, parentCol: key.from_col, many: false });
              }
            }
            if (!joins.has(embed.key)) joins.set(embed.key, await relation(rest, embed));
            const filters = embedFilters.get(embed.key) ?? [];
            if (embed.inner || orGroups.some(parts => parts.some(part => part.includes(embed.key + ".not.is.null")))) {
              const join = joins.get(embed.key)!;
              const conditions = filters.map(([column, expression]) => filter(column, expression, params));
              const matched = `EXISTS (SELECT 1 FROM ${schema}.${ident(embed.table)} AS linked WHERE linked.${ident(join.childCol)}::text = ${schema}.${table}.${ident(join.parentCol)}::text${
                conditions.map((condition) => ` AND ${condition}`).join("")})`;
              if (embed.inner) where.push(matched);
              exists.set(embed.key, matched);
            }
          }
          for (const parts of orGroups) where.push("(" + parts.map(part => orPart(part, params, exists)).join(" OR ") + ")");
          const whereSql = where.length ? " WHERE " + where.join(" AND ") : "";
          const found = (await db.query<Record<string, unknown>>(`SELECT * FROM ${schema}.${table}${whereSql}${order} LIMIT ${limit} OFFSET ${offset}`, params)).rows;
          await attach(rest, found, select.embeds, joins, embedFilters);
          const total = counted
            ? Number((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${schema}.${table}${whereSql}`, params)).rows[0].n)
            : null;
          return { rows: found, total };
        });
        const projected = select.columns === null || select.columns.includes("*")
          ? rows
          : rows.map((row) => {
              const out: Record<string, unknown> = {};
              for (const column of select.columns ?? []) out[column] = row[ident(column).slice(1, -1)];
              for (const embed of select.embeds) out[embed.key] = row[embed.key];
              return out;
            });
        // An exact count with an offset past it answers 416, as PostgREST does.
        if (total !== null && offset > total)
          return send(416, { code: "PGRST103", message: "Requested range not satisfiable", details: `An offset of ${offset} was requested, but there are only ${total} rows.`, hint: null }, { "Content-Range": `*/${total}` });
        const headers: Record<string, string> = {};
        if (total !== null) headers["Content-Range"] = projected.length ? `${offset}-${offset + projected.length - 1}/${total}` : `*/${total}`;
        if (request.method === "HEAD") return send(200, undefined, headers);
        if ((request.headers.accept ?? "").includes("vnd.pgrst.object+json")) {
          if (projected.length !== 1)
            return send(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `The result contains ${projected.length} rows`, hint: null });
          return send(200, projected[0], headers);
        }
        return send(200, projected, headers);
      }

      if (request.method === "DELETE") {
        const params: unknown[] = [];
        const where: string[] = [];
        for (const [key, value] of url.searchParams) {
          if (key === "select" || key === "columns") continue;
          where.push(filter(key, value, params));
        }
        const rows = (await asService(request.headers, () => db.query(`DELETE FROM ${schema}.${table}${where.length ? " WHERE " + where.join(" AND ") : ""} RETURNING *`, params))).rows;
        const returning = (request.headers.prefer ?? "").includes("return=representation");
        return returning ? send(200, rows) : send(204);
      }

      if (request.method === "POST") {
        const payload = JSON.parse(await body(request)) as Record<string, unknown> | Record<string, unknown>[];
        const records = Array.isArray(payload) ? payload : [payload];
        const returning = (request.headers.prefer ?? "").includes("return=representation");
        // Upsert, as supabase-js sends it: Prefer resolution=merge-duplicates plus ?on_conflict=cols.
        const merge = (request.headers.prefer ?? "").includes("resolution=merge-duplicates");
        // ignoreDuplicates: Prefer resolution=ignore-duplicates, an existing row is left as it is and not returned.
        const ignore = (request.headers.prefer ?? "").includes("resolution=ignore-duplicates");
        const conflict = (url.searchParams.get("on_conflict") ?? "").split(",").map((c) => c.trim()).filter(Boolean);
        const out: unknown[] = [];
        await asService(request.headers, async () => {
          for (const record of records) {
            const keys = Object.keys(record);
            const params = await Promise.all(keys.map((key) => columnValue(schemaName, rest, key, record[key])));
            const upsert = ignore && conflict.length
              ? ` ON CONFLICT (${conflict.map(ident).join(", ")}) DO NOTHING`
              : merge && conflict.length
              ? ` ON CONFLICT (${conflict.map(ident).join(", ")}) DO UPDATE SET ${keys.filter((k) => !conflict.includes(k)).map((k) => `${ident(k)} = EXCLUDED.${ident(k)}`).join(", ") || `${ident(conflict[0])} = EXCLUDED.${ident(conflict[0])}`}`
              : "";
            const result = await db.query(
              `INSERT INTO ${schema}.${table} (${keys.map(ident).join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")})${upsert}${returning ? " RETURNING *" : ""}`,
              params,
            );
            out.push(...result.rows);
          }
        });
        return returning ? send(201, Array.isArray(payload) ? out : out[0]) : send(201);
      }
      if (request.method === "PATCH") {
        const changes = JSON.parse(await body(request)) as Record<string, unknown>;
        const keys = Object.keys(changes);
        if (keys.length === 0) return send(400, { code: "PGRST000", message: "Empty update" });
        const params: unknown[] = await Promise.all(keys.map((key) => columnValue(schemaName, rest, key, changes[key])));
        const where: string[] = [];
        for (const [key, value] of url.searchParams) {
          if (key === "select" || key === "columns") continue;
          if (key === "or") {
            const parts = splitSelect(value.replace(/^\(|\)$/g, ""));
            where.push("(" + parts.map(part => orPart(part, params, new Map())).join(" OR ") + ")");
            continue;
          }
          where.push(filter(key, value, params));
        }
        const sql = `UPDATE ${schema}.${table} SET ${keys.map((key, i) => `${ident(key)} = $${i + 1}`).join(", ")}${
          where.length ? " WHERE " + where.join(" AND ") : ""
        } RETURNING *`;
        const rows = (await asService(request.headers, () => db.query(sql, params))).rows;
        if ((request.headers.accept ?? "").includes("vnd.pgrst.object+json")) {
          if (rows.length !== 1)
            return send(406, {
              code: "PGRST116",
              message: "JSON object requested, multiple (or no) rows returned",
              details: `The result contains ${rows.length} rows`,
              hint: null,
            });
          return send(200, rows[0]);
        }
        return send(200, rows);
      }
      return send(404, { code: "PGRST000", message: `Unsupported ${request.method} ${url.pathname}` });
    } catch (error) {
      return fail(error);
    }
  }

  const server = createServer((request, response) => void handle(request, response));
  // A cold import or a busy machine can outlast Node's five idle seconds between two requests. The kept
  // connection would then drop just as the next one goes out, so it stays open until the suite closes the server.
  server.keepAliveTimeout = options.keepAliveTimeout ?? 0;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
