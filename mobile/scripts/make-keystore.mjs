// Create the release signing key, once.
//
// READ THIS BEFORE RUNNING IT. An Android app is identified by its signature,
// not by its name: the Play Store, and every phone that has it installed, will
// only accept an update signed by the SAME key. Lose this file or its password
// and there is no recovery and no appeal — the app can never be updated again,
// only republished under a new identity that nobody who installed the old one
// will be offered. So it belongs in a backup that survives this computer.
//
// It is written to the repository's .secrets/ directory, which is gitignored, and
// the password goes beside it rather than into the build file — so a clone can
// still build a debug APK, and a release build simply does not happen on a
// machine that does not have the key.
//
// Refuses to overwrite an existing key, for the reason above.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT = join(HERE, "..", "..");
const SECRETS = join(PROJECT, ".secrets");
const KEYSTORE = join(SECRETS, "dumbemail-release.jks");
const PROPERTIES = join(HERE, "..", "android", "keystore.properties");

const ALIAS = "dumbemail";
/** Play requires a key valid well past any plausible update; 10000 days is the
 *  documented floor and the conventional answer. */
const VALIDITY_DAYS = 10000;

if (existsSync(KEYSTORE)) {
  console.error(`refusing to overwrite the existing key at ${KEYSTORE}`);
  console.error("a second key would be a different app to every phone that has this one.");
  process.exit(1);
}

/** Long and random: this is never typed by a human, only read from the file. */
const password = randomBytes(24).toString("base64url");

mkdirSync(SECRETS, { recursive: true });

execFileSync(
  "keytool",
  [
    "-genkeypair",
    "-v",
    "-keystore", KEYSTORE,
    "-alias", ALIAS,
    "-keyalg", "RSA",
    "-keysize", "4096",
    "-validity", String(VALIDITY_DAYS),
    "-storepass", password,
    "-keypass", password,
    // No real name, address or email: a certificate's subject is embedded in
    // every copy of the APK and readable by anyone who downloads it.
    "-dname", "CN=DumbEmail, OU=DumbEmail, O=DumbEmail, C=IL",
  ],
  { stdio: ["ignore", "ignore", "inherit"] },
);

writeFileSync(
  PROPERTIES,
  `# Release signing. Gitignored — see scripts/make-keystore.mjs.
#
# Without this file the project still builds a DEBUG apk; only release signing
# is unavailable. Losing the keystore it points at means the app can never be
# updated again, so back that file up off this machine.
storeFile=${relative(dirname(PROPERTIES), KEYSTORE).replace(/\\/g, "/")}
storePassword=${password}
keyAlias=${ALIAS}
keyPassword=${password}
`,
  "utf8",
);

console.log(`key written to  ${KEYSTORE}`);
console.log(`password in     ${PROPERTIES}`);
console.log("");
console.log("BACK BOTH UP SOMEWHERE THAT IS NOT THIS COMPUTER.");
console.log("Without them this app can never be updated again.");
