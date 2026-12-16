import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import test from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const locationGuid = "ae72c70c-b39a-4292-b669-2b9555797bd5";
const ref = "a".repeat(40);

async function runSync({ dryRun = false, unchanged = false, unconfirmed = false, alreadyStaged = false, explicitPublish = false, verify = false, checks = false } = {}) {
  const calls: Array<{ path: string; body: unknown }> = [];
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const path = request.url ?? "";
    const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : null;
    calls.push({ path, body });
    const payload = path.startsWith("/api/toast/menu/published-sync")
      ? unchanged ? { publishedMenuRef: ref, unchanged: true } : {
        publishedMenuRef: ref, applied: !dryRun, dryRun,
        publishRequired: alreadyStaged,
        publicationChecks: checks ? [{ id: "item", name: "New" }] : undefined,
        updated: dryRun || alreadyStaged ? [] : [{ name: "Old", nextName: "New", currentPrice: 14, nextPrice: 14 }],
      }
      : path.startsWith("/api/toast/menu/verify-publication") ? { verified: verify, count: 1, locationGuid }
      : path.startsWith("/api/toast/menu/publish-metadata")
        ? { lastUpdated: "2026-12-02T19:30:00Z" }
        : unconfirmed ? { unconfirmed: [{ locationGuid }] } : { published: [{ locationGuid }] };
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(payload));
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const execution = run(process.execPath, ["sync-prices.js"], {
      env: {
        PATH: process.env.PATH,
        ADMIN_BASE_URL: `http://127.0.0.1:${address.port}`,
        STACK_AUTH_API_KEY: "test-key",
        TOAST_PRICE_SYNC_LOCATION: "South Creek",
        TOAST_PRICE_SYNC_LOCATION_GUID: locationGuid,
        TOAST_PRICE_SYNC_PUBLISHED_REF: ref,
        TOAST_PRICE_SYNC_PUBLISHED_CHANGES_ONLY: explicitPublish ? "0" : "1",
        TOAST_PRICE_SYNC_PUBLISH: "1",
        TOAST_PRICE_SYNC_DRY_RUN: dryRun ? "1" : "0",
        TOAST_PRICE_SYNC_METADATA_DELAY_MS: "0",
      },
    });
    if (unconfirmed && !verify) await assert.rejects(execution, /unconfirmed/i);
    else await execution;
    return calls;
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("a name-only change publishes only the location and public revision submitted by the job", async () => {
  const calls = await runSync();
  assert.deepEqual(calls[0], {
    path: `/api/toast/menu/published-sync?locationGuid=${locationGuid}`,
    body: { apply: true, publishedMenu: { ref, changedOnly: true } },
  });
  assert.deepEqual(calls.filter(({ path }) => path === "/api/toast/publish"), [
    { path: "/api/toast/publish", body: { locationGuids: [locationGuid] } },
  ]);
});

test("a dry-run and an unchanged publication make no Toast publish request", async () => {
  const dryRun = await runSync({ dryRun: true });
  assert.equal(dryRun.length, 1);
  assert.equal((dryRun[0]?.body as { apply: boolean }).apply, false);
  assert.equal((await runSync({ unchanged: true })).length, 1);
});

test("an unconfirmed Toast publish fails the job without a second publish attempt", async () => {
  const calls = await runSync({ unconfirmed: true });
  assert.equal(calls.filter(({ path }) => path === "/api/toast/publish").length, 1);
});

test("publishing the website publishes a linked change that was already staged in Toast", async () => {
  const calls = await runSync({ alreadyStaged: true });
  assert.equal(calls.filter(({ path }) => path === "/api/toast/publish").length, 1);
});

test("an explicit website republish sends the requested location through reconciliation", async () => {
  const calls = await runSync({ alreadyStaged: true, explicitPublish: true });
  assert.deepEqual(calls[0]?.body, { apply: true, publishedMenu: { ref, changedOnly: false } });
  assert.equal(calls.filter(({ path }) => path === "/api/toast/publish").length, 1);
});

test("an ambiguous response can be resolved only by verifying live items, without a second publish", async () => {
  for (const verify of [true, false]) {
    const calls = await runSync({ unconfirmed: true, verify, checks: true });
    assert.equal(calls.filter(({ path }) => path === "/api/toast/publish").length, 1);
    assert.deepEqual(calls.at(-1), {
      path: `/api/toast/menu/verify-publication?locationGuid=${locationGuid}`,
      body: [{ id: "item", name: "New" }],
    });
  }
});
