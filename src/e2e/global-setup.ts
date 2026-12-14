import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** A fresh database with the current schema for every end-to-end run. */
export default function setup() {
  const dir = path.join(process.cwd(), ".local-sandbox", "e2e");
  fs.mkdirSync(dir, { recursive: true });
  const db = path.join(dir, "e2e.db");
  // Create the SQLite file first to avoid schema-engine creation failures on Windows.
  fs.writeFileSync(db, "");
  execSync("npx prisma db push --skip-generate", {
    env: { ...process.env, DATABASE_URL: `file:${db.split(path.sep).join("/")}` },
    stdio: "pipe",
  });
}
