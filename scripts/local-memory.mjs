import { mkdirSync, openSync, closeSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initializeMemory, memoryOperation } from "../server/memory-store.js";
import { mailOperation } from "../server/mail-store.js";
import { validTenant } from "../server/tenants.js";

// Match Durable Object isolation without keeping an open handle for every demo.
export function localMemory(root) {
  const directory = path.join(root, "memory");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return {
    getByName(id) {
      if (!validTenant(id)) throw Error("Invalid memory workspace");
      const file = path.join(directory, id + ".sqlite");
      const run = (operation) => {
        closeSync(openSync(file, "a", 0o600));
        const db = new DatabaseSync(file);
        try {
          db.exec("PRAGMA busy_timeout=5000");
          db.exec("BEGIN IMMEDIATE");
          const sql = (query, ...args) => db.prepare(query).all(...args);
          const result = operation(sql);
          db.exec("COMMIT");
          return result;
        } finally {
          // Closing also rolls back an interrupted transaction.
          db.close();
        }
      };
      return {
        mail: request => run(sql => mailOperation(sql, request)),
        memory: request => run(sql => {
          initializeMemory(sql);
          return memoryOperation(sql, request);
        }),
      };
    },
  };
}
