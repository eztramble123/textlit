import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createHttpServer } from "../src/http/server.ts";
import { buildSendblueHarness, sendbluePayload, silentLogger, SECRET, OWNER } from "./helpers.ts";

// Boots the real node:http server and drives it over a real socket — verifying
// routing, raw-body signature verification, and the health check end to end.
const withServer = async (
  fn: (base: string, sends: ReturnType<typeof buildSendblueHarness>["sends"]) => Promise<void>,
): Promise<void> => {
  const h = buildSendblueHarness();
  const server = createHttpServer(h.service, silentLogger);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`, h.sends);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
};

test("GET /healthz and / return ok (platform health check)", async () => {
  await withServer(async (base) => {
    for (const path of ["/healthz", "/"]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.equal(((await res.json()) as { status: string }).status, "ok", path);
    }
  });
});

test("a correctly signed inbound webhook is accepted and acknowledged", async () => {
  await withServer(async (base, sends) => {
    const res = await fetch(`${base}/webhooks/sendblue/receive`, {
      method: "POST",
      headers: { "content-type": "application/json", "sb-signing-secret": SECRET },
      body: JSON.stringify(sendbluePayload({ content: "Build a tip calculator website" })),
    });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { action: string }).action, "create");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]!.body.number, OWNER);
  });
});

test("an incorrectly signed webhook is rejected with 401", async () => {
  await withServer(async (base, sends) => {
    const res = await fetch(`${base}/webhooks/sendblue/receive`, {
      method: "POST",
      headers: { "content-type": "application/json", "sb-signing-secret": "wrong" },
      body: JSON.stringify(sendbluePayload({ content: "build a game" })),
    });
    assert.equal(res.status, 401);
    assert.equal(sends.length, 0);
  });
});

test("status webhook records SMS fallback over HTTP", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/webhooks/sendblue/status`, {
      method: "POST",
      headers: { "content-type": "application/json", "sb-signing-secret": SECRET },
      body: JSON.stringify(
        sendbluePayload({ message_handle: "s2", status: "DELIVERED", was_downgraded: true, is_outbound: true }),
      ),
    });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { smsFallback: boolean }).smsFallback, true);
  });
});
