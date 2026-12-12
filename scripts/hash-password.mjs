// Makes the Argon2id hash for the ADMIN_PASSWORD_HASH environment variable.
//
// Usage: npm run hash-password
// Type the new admin password twice; it is not shown on screen and is never stored anywhere.
// Copy the printed line ($argon2id$...) into the ADMIN_PASSWORD_HASH variable in Vercel.

import { Algorithm, hash, verify } from "@node-rs/argon2";
import { validPasswordHash } from "../api/_admin.js";

// OWASP-recommended Argon2id settings with extra memory: 64 MiB, 3 passes, 1 lane
const OPTIONS = { algorithm: Algorithm.Argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 };
const MIN_LENGTH = 12;

function ask(prompt) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    console.error(
      "No interactive terminal: the password would be visible as you type.\n" +
        "Run this in PowerShell, Command Prompt or Windows Terminal (in Git Bash: winpty npm run hash-password).",
    );
    process.exit(1);
  }
  return new Promise((resolve) => {
    let value = "";
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          // Ctrl+C
          stdin.setRawMode(false);
          stdout.write("\n");
          process.exit(130);
        } else if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          return resolve(value);
        } else if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
        } else if (ch >= " ") {
          value += ch;
        }
      }
    };
    stdin.on("data", onData);
  });
}

const password = await ask("New admin password: ");
if (password.length < MIN_LENGTH) {
  console.error(`Use at least ${MIN_LENGTH} characters (a long passphrase of 4–5 random words is best).`);
  process.exit(1);
}
if (password.length > 1024) {
  console.error("Use at most 1024 characters.");
  process.exit(1);
}
if ((await ask("Repeat the password: ")) !== password) {
  console.error("The passwords do not match. Nothing was created.");
  process.exit(1);
}

const result = await hash(password, OPTIONS);
if (!validPasswordHash(result) || !(await verify(result, password))) {
  console.error("Could not create a valid hash.");
  process.exit(1);
}
console.log(`
ADMIN_PASSWORD_HASH (copy the whole line, starting with $argon2id$):

${result}

This hash is not secret in the way the password is, but keep it private: put it only in
Vercel's environment variables (or your local .env.local), never in a file in Git.
`);
