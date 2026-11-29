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

  console.log(`${LOCATION_LABEL} Toast price sync complete.`);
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
        `- ${item.name}: $${Number(item.currentPrice).toFixed(2)} -> $${Number(item.nextPrice).toFixed(2)}`
      );
    });
  }

  if (wouldUpdate.length > 0) {
    console.log("\nWould update items:");
    wouldUpdate.forEach((item) => {
      console.log(
        `- ${item.name}: $${Number(item.currentPrice).toFixed(2)} -> $${Number(item.nextPrice).toFixed(2)}`
      );
    });
  }

  if (failed.length > 0) {
    console.log("\nFailed items:");
    failed.forEach((item) => {
      console.log(`- ${item.name}: ${item.status}${item.error ? ` (${item.error})` : ""}`);
    });
  }

  return { failedCount: failed.length, updatedCount: updated.length };
}

async function publishChanges(adminBaseUrl, headers) {
  console.log(`\nPublishing ${LOCATION_LABEL} Toast config changes...`);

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
    // The publish request was sent but Toast's response did not confirm it.
    // Never log the raw response (it may carry sensitive data) and never retry
    // automatically: verify the Toast config changes page by hand.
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

  if (failed.length > 0 || skipped.length > 0) {
    console.error("\nToast publish reported failed or skipped locations.");
    process.exit(1);
  }
}

async function main() {
  const stackApiKey = readRequiredEnv("STACK_AUTH_API_KEY");
  const adminBaseUrl = normalizeBaseUrl(process.env.ADMIN_BASE_URL?.trim() || DEFAULT_ADMIN_BASE_URL);
  const dryRun = ["1", "true", "yes"].includes(
    String(process.env.TOAST_PRICE_SYNC_DRY_RUN || "").trim().toLowerCase()
  );
  const endpoint = new URL(ENDPOINT_PATH, adminBaseUrl);
  const authHeaders = {
    Accept: "application/json",
    Authorization: `Bearer ${stackApiKey}`,
    "Content-Type": "application/json",
    "x-api-key": stackApiKey,
    "x-stack-api-key": stackApiKey,
  };

  if (!dryRun) {
    endpoint.searchParams.set("apply", "1");
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ apply: !dryRun }),
  });

  const payload = await readJsonResponse(response);
  const { failedCount, updatedCount } = summarizeResult(payload);

  if (!response.ok) {
    console.error(`\nRequest failed with HTTP ${response.status}.`);
    if (payload.error) {
      console.error(payload.error);
    }
    process.exit(1);
  }

  if (failedCount > 0) {
    console.error("\nToast price sync reported failed items.");
    process.exit(1);
  }

  if (dryRun) {
    return;
  }

  const publishAfterUpdate = PUBLISH_AFTER_SYNC && updatedCount > 0;
  const forcePublish = FORCE_PUBLISH && !publishAfterUpdate;

  if (!publishAfterUpdate && !forcePublish) {
    if (updatedCount === 0) {
      console.log("\nNo price changes applied; skipping publish.");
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

  await publishChanges(adminBaseUrl, authHeaders);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
