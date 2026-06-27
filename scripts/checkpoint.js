// Online WAL checkpoint for the server DB. Collapses the -wal file back into the
// main dumbemail.db so a single-file copy is a fully consistent snapshot (no need
// to also grab -wal/-shm). Meant to run INSIDE the app container, which has
// better-sqlite3 and the mounted /app/data volume:
//
//   docker cp scripts/checkpoint.js <container>:/app/data/_ckpt.js
//   docker exec <container> node /app/data/_ckpt.js
//   docker cp <container>:/app/data/dumbemail.db backups/...
//
// (The deploy script does exactly this.) Absolute require path so it resolves no
// matter the cwd it's launched from.
const Database = require("/app/node_modules/better-sqlite3");
const db = new Database("/app/data/dumbemail.db");
db.pragma("wal_checkpoint(TRUNCATE)");
db.close();
