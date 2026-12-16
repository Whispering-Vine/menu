#!/usr/bin/env node

const DEFAULT_ADMIN_BASE_URL = "https://admin.wvwine.co";
const ENDPOINT_PATH =
  process.env.TOAST_PRICE_SYNC_ENDPOINT_PATH?.trim() || "/api/toast/menu/fourth-linked-prices";
const LOCATION_LABEL = process.env.TOAST_PRICE_SYNC_LOCATION?.trim() || "Fourth Street";
const LOCATION_GUID = process.env.TOAST_PRICE_SYNC_LOCATION_GUID?.trim() || "";
const PUBLISH_AFTER_SYNC = ["1", "true", "yes"].includes(
  String(process.env.TOAST_PRICE_SYNC_PUBLISH || "").trim().toLowerCase()
);
const FORCE_PUBLISH = ["1", "true", "yes"].includes(
  String(process.env.TOAST_PRICE_SYNC_FORCE_PUBLISH || "").trim().toLowerCase()
);

const PUBLISHED_MENU_REF = process.env.TOAST_PRICE_SYNC_PUBLISHED_REF?.trim();
const USE_PUBLISHED_MENU = PUBLISHED_MENU_REF || process.env.TOAST_PRICE_SYNC_USE_PUBLISHED_MENU === "1";
const PUBLISHED_CHANGES_ONLY = process.env.TOAST_PRICE_SYNC_PUBLISHED_CHANGES_ONLY === "1";

function describeItemUpdate(item) {
  return [
    item.currentPrice !== item.nextPrice
      ? `$${Number(item.currentPrice).toFixed(2)} → $${Number(item.nextPrice).toFixed(2)}`
      : null,
    item.nextName ? `name → ${item.nextName}` : null,
    item.nextPosName ? `POS label → ${item.nextPosName}` : null,
  ].filter(Boolean).join(", ");
}

function readRequiredEnv(name) {
  const value = process.env[name]?.trim();
  if (value) {
    return value;
  }

  throw new Error(`Missing required environment variable: ${name}`);
}

function normalizeBaseUrl(value) {
  return value.replace(/\/+$/, "");
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text);
  } catch {
    return { rawResponse: text };
  }
}

function summarizeResult(payload) {
  const failed = Array.isArray(payload.failed) ? payload.failed : [];
  const wouldUpdate = Array.isArray(payload.wouldUpdate) ? payload.wouldUpdate : [];
  const updated = Array.isArray(payload.updated) ? payload.updated : [];
  const skipped = Array.isArray(payload.skipped) ? payload.skipped : [];

  console.log(`${LOCATION_LABEL} Toast menu sync complete.`);
  console.log(`Applied: ${payload.applied === true}`);
  console.log(`Dry run: ${payload.dryRun === true}`);
  console.log(`Linked prices: ${payload.linkedPriceCount ?? payload.itemCount ?? 0}`);
  console.log(`Items checked: ${payload.itemCount ?? 0}`);
  console.log(`Updated: ${updated.length}`);
  console.log(`Would update: ${wouldUpdate.length}`);
  console.log(`Skipped: ${skipped.length}`);
  console.log(`Failed: ${failed.length}`);

  if (updated.length > 0) {
    console.log("\nUpdated items:");
    updated.forEach((item) => {
      console.log(
        `- ${item.name}: ${describeItemUpdate(item)}`
      );
    });
  }

  if (wouldUpdate.length > 0) {
    console.log("\nWould update items:");
    wouldUpdate.forEach((item) => {
      console.log(
        `- ${item.name}: ${describeItemUpdate(item)}`
      );
    });
  }

  if (failed.length > 0) {
    console.log("\nFailed items:");
    failed.forEach((item) => {
      console.log(`- ${item.name}: ${item.status}${item.error ? ` (${item.error})` : ""}`);
    });
  }

  for (const item of payload.results ?? []) {
    if (item.warning) console.warn(`::warning::${item.warning}`);
    if (item.preservedAlias) console.log(`- Preserved Toast name: ${item.preservedAlias}`);
  }

  return { failedCount: failed.length, updatedCount: updated.length };
}

const METADATA_POST_READ_DELAY_MS = Number.isFinite(Number(process.env.TOAST_PRICE_SYNC_METADATA_DELAY_MS))
  && process.env.TOAST_PRICE_SYNC_METADATA_DELAY_MS !== undefined
  ? Number(process.env.TOAST_PRICE_SYNC_METADATA_DELAY_MS)
  : 30000;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

// Supporting evidence only. One read, no retry, never throws. Logs only a
// validated timestamp or a short reason, never any other response content.
async function readMenuPublishMetadata(adminBaseUrl, headers) {
  try {
    const url = new URL("/api/toast/menu/publish-metadata", adminBaseUrl);
    url.searchParams.set("locationGuid", LOCATION_GUID);
    const response = await fetch(url, { headers });
    if (!response.ok) {
      return { ok: false, reason: `HTTP ${response.status}` };
    }
    const body = await response.json().catch(() => null);
    const value = body && typeof body.lastUpdated === "string" ? body.lastUpdated : "";
    if (!ISO_TIMESTAMP.test(value) || Number.isNaN(Date.parse(value))) {
      return { ok: false, reason: "lastUpdated missing or not a timestamp" };
    }
    return { ok: true, lastUpdated: value };
  } catch {
    return { ok: false, reason: "read error" };
  }
}

function describeMetadataEvidence(before, after) {
  if (!before.ok || !after.ok) {
    return `Toast menu publication time: could not compare (before: ${
      before.ok ? "ok" : before.reason
    }, after: ${after.ok ? "ok" : after.reason}). No evidence either way.`;
  }
  if (Date.parse(after.lastUpdated) > Date.parse(before.lastUpdated)) {
    return `Toast menu publication time advanced (${before.lastUpdated} -> ${after.lastUpdated}). A menu publication was observed after our call; this does not prove our request caused it.`;
  }
  return `Toast menu publication time unchanged (${after.lastUpdated}). This does not prove a publish failed (a publish with no menu changes leaves it unchanged) or succeeded.`;
}

async function verifyLiveChanges(adminBaseUrl, headers, checks) {
  if (!Array.isArray(checks) || !checks.length) return false;
  const url = new URL("/api/toast/menu/verify-publication", adminBaseUrl);
  url.searchParams.set("locationGuid", LOCATION_GUID);
  try {
    const response = await fetch(url, {
      method: "POST", headers, body: JSON.stringify(checks), signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return false;
    const result = await response.json();
    return result.verified === true && result.locationGuid === LOCATION_GUID && result.count === checks.length;
  } catch {
    return false;
  }
}

async function publishChanges(adminBaseUrl, headers, checks) {
  console.log(`\nPublishing ${LOCATION_LABEL} Toast config changes...`);

  const metadataBefore = await readMenuPublishMetadata(adminBaseUrl, headers);

  const response = await fetch(new URL("/api/toast/publish", adminBaseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify({ locationGuids: [LOCATION_GUID] }),
  });

  const payload = await readJsonResponse(response);
  const published = Array.isArray(payload.published) ? payload.published : [];
  const failed = Array.isArray(payload.failed) ? payload.failed : [];
  const skipped = Array.isArray(payload.skipped) ? payload.skipped : [];
  const unconfirmed = Array.isArray(payload.unconfirmed) ? payload.unconfirmed : [];

  console.log(`Toast publish complete (${LOCATION_LABEL}).`);
  console.log(`Published: ${published.length}`);
  console.log(`Publish failed: ${failed.length}`);
  console.log(`Publish skipped: ${skipped.length}`);
  console.log(`Publish unconfirmed: ${unconfirmed.length}`);

  // Supporting evidence only: it never changes the publish classification or
  // exit code below, and the publish is never retried.
  await new Promise((resolve) => setTimeout(resolve, METADATA_POST_READ_DELAY_MS));
  const metadataAfter = await readMenuPublishMetadata(adminBaseUrl, headers);
  console.log(describeMetadataEvidence(metadataBefore, metadataAfter));

  [...published, ...failed, ...skipped].forEach((result) => {
    console.log(
      `- ${result.restaurantName}: ${result.status}${result.message ? ` (${result.message})` : ""}`
    );
  });

  if (!response.ok) {
    console.error(`\nPublish request failed with HTTP ${response.status}.`);
    if (payload.error) {
      console.error(payload.error);
    }
    process.exit(1);
  }

  if (unconfirmed.length > 0) {
    // Read only. Never repeat the publish, including after a timeout.
    if (unconfirmed.length === 1 && unconfirmed[0].locationGuid === LOCATION_GUID &&
        !failed.length && !skipped.length && !published.length &&
        await verifyLiveChanges(adminBaseUrl, headers, checks)) {
      console.log(`Verified ${checks.length} linked item(s) on the live ${LOCATION_LABEL} Toast menu.`);
      return;
    }
    unconfirmed.forEach((result) => {
      console.error(
        `- ${result.restaurantName ?? LOCATION_LABEL}: publish outcome UNCONFIRMED (Toast response did not confirm success).`
      );
    });
    console.error(
      "\nToast publish outcome is unconfirmed. Not retrying. Check the Toast config changes page for this location before assuming prices are live."
    );
    process.exit(1);
  }

  if (failed.length > 0 || skipped.length > 0 || published.length !== 1 || published[0].locationGuid !== LOCATION_GUID) {
    console.error("\nToast did not confirm publication for the requested location.");
    process.exit(1);
  }
}

async function main() {
  const stackApiKey = readRequiredEnv("STACK_AUTH_API_KEY");
  const adminBaseUrl = normalizeBaseUrl(process.env.ADMIN_BASE_URL?.trim() || DEFAULT_ADMIN_BASE_URL);
  const dryRun = ["1", "true", "yes"].includes(
    String(process.env.TOAST_PRICE_SYNC_DRY_RUN || "").trim().toLowerCase()
  );
  const endpoint = new URL(USE_PUBLISHED_MENU ? "/api/toast/menu/published-sync" : ENDPOINT_PATH, adminBaseUrl);
  if (USE_PUBLISHED_MENU) {
    if (!LOCATION_GUID) throw new Error("TOAST_PRICE_SYNC_LOCATION_GUID is required for published menus.");
    endpoint.searchParams.set("locationGuid", LOCATION_GUID);
  }
  const authHeaders = {
    Accept: "application/json",
    Authorization: `Bearer ${stackApiKey}`,
    "Content-Type": "application/json",
    "x-api-key": stackApiKey,
    "x-stack-api-key": stackApiKey,
  };

  if (!dryRun && !USE_PUBLISHED_MENU) {
    endpoint.searchParams.set("apply", "1");
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      apply: !dryRun,
      ...(USE_PUBLISHED_MENU ? {
        publishedMenu: { ref: PUBLISHED_MENU_REF, changedOnly: PUBLISHED_CHANGES_ONLY },
      } : {}),
    }),
  });

  const payload = await readJsonResponse(response);
  if (!response.ok) {
    console.error(`\nRequest failed with HTTP ${response.status}.`);
    if (payload.error) {
      console.error(payload.error);
    }
    process.exit(1);
  }

  if (USE_PUBLISHED_MENU && (
    !/^[0-9a-f]{40}$/i.test(payload.publishedMenuRef ?? "") ||
    (PUBLISHED_MENU_REF && payload.publishedMenuRef !== PUBLISHED_MENU_REF)
  )) {
    throw new Error("Vine Admin did not confirm the requested published menu revision.");
  }
  if (payload.unchanged === true) {
    console.log(`${LOCATION_LABEL} menu content did not change.`);
    return;
  }
  if (payload.applied !== !dryRun) {
    throw new Error("Vine Admin did not confirm the requested Toast sync mode.");
  }

  const { failedCount, updatedCount } = summarizeResult(payload);
  if (failedCount > 0) {
    console.error("\nToast menu sync reported failed items.");
    process.exit(1);
  }

  if (dryRun) {
    return;
  }

  const hasStagedMenuChange = PUBLISHED_MENU_REF && payload.publishRequired === true;
  const publishAfterUpdate = PUBLISH_AFTER_SYNC && (updatedCount > 0 || hasStagedMenuChange);
  const forcePublish = FORCE_PUBLISH && !publishAfterUpdate;

  if (!publishAfterUpdate && !forcePublish) {
    if (updatedCount === 0) {
      console.log("\nNo Toast item changes applied.");
    }
    return;
  }

  if (forcePublish) {
    console.log(
      "\nForce publish requested via manual dispatch; publishing staged changes without a price update."
    );
  }

  if (!LOCATION_GUID) {
    console.error("\nTOAST_PRICE_SYNC_LOCATION_GUID is required when publish is enabled.");
    process.exit(1);
  }

  await publishChanges(adminBaseUrl, authHeaders, forcePublish ? undefined : payload.publicationChecks);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
