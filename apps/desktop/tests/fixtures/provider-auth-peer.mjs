#!/usr/bin/env node
// Runs behind a real login PTY. The credential marker represents only fixture state.
import { createInterface } from "node:readline";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const { args, status, logout, credential, approve } = JSON.parse(process.env.LUMO_QA_AUTH);
const actual = process.argv.slice(2);
if (actual[0] === "--version") {
  console.log("auth-fixture 1.0");
} else if (status && isDeepStrictEqual(actual, status)) {
  const loggedIn = existsSync(credential);
  console.log(JSON.stringify({ loggedIn }));
  process.exitCode = loggedIn ? 0 : 1;
} else if (logout && isDeepStrictEqual(actual, logout)) {
  rmSync(credential, { force: true });
} else if (process.stdin.isTTY && process.stdout.isTTY && isDeepStrictEqual(actual, args)) {
  console.log("WAITING_FOR_AUTHORIZATION");
  const input = createInterface({ input: process.stdin });
  for await (const line of input) {
    if (line === approve) {
      writeFileSync(credential, "fixture-authorized");
      console.log("AUTHORIZATION_COMPLETE");
      break;
    }
    if (line === "reject") {
      process.exitCode = 7;
      break;
    }
  }
  input.close();
} else {
  console.error("Unexpected authentication invocation:", actual);
  process.exitCode = 2;
}
