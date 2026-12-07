import assert from "node:assert/strict";
import { apiKeyIdentity, maskApiKey } from "../extensions/lib/store.ts";

const key = "sk-proj-4f9c2a7d1e8b3c6a5f0d9e2b7c4a1f8e";

// Masks keep the vendor prefix and last four characters, never the middle.
assert.equal(maskApiKey(key), "sk-…1f8e");
assert.equal(maskApiKey("gsk_0123456789abcdefghijWXYZ"), "gsk_…WXYZ");
// Shorter keys show less, down to nothing, so a mask never reveals most of a key.
assert.equal(maskApiKey("abcd-0123456789xyz"), "abcd-…");
assert.equal(maskApiKey("abcd-efgh"), "…");

// Labels are stored under a hash: stable per key, distinct between keys, secret-free.
assert.equal(apiKeyIdentity("openai", key), apiKeyIdentity("openai", key));
assert.notEqual(apiKeyIdentity("openai", key), apiKeyIdentity("openai", `${key}x`));
assert.notEqual(apiKeyIdentity("openai", key), apiKeyIdentity("deepseek", key));
assert.ok(!apiKeyIdentity("openai", key).includes(key.slice(3, 15)));

console.log("store: ok");
