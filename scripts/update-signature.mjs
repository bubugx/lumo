import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";

export function verifyUpdateSignature(encodedKey, artifact, version, bytes) {
  const keyText = Buffer.from(encodedKey.trim(), "base64").toString();
  const keyBytes = Buffer.from(keyText.trim().split("\n")[1], "base64");
  const key = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), keyBytes.subarray(10)]),
  });
  const lines = Buffer.from(artifact.signature, "base64").toString().trim().split("\n");
  const signature = Buffer.from(lines[1], "base64");
  assert.ok(signature.subarray(2, 10).equals(keyBytes.subarray(2, 10)), "Signature key mismatch");
  assert.equal(signature.subarray(0, 2).toString(), "ED");
  assert.ok(
    verify(null, createHash("blake2b512").update(bytes).digest(), key, signature.subarray(10)),
    "Invalid archive signature",
  );
  const comment = lines[2].replace(/^trusted comment: /, "");
  assert.ok(
    comment.split(/\s+/).includes("version:" + version),
    "Signature must bind the release version",
  );
  assert.ok(
    verify(
      null,
      Buffer.concat([signature.subarray(10), Buffer.from(comment)]),
      key,
      Buffer.from(lines[3], "base64"),
    ),
    "Invalid version signature",
  );
}
