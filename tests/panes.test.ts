import { expect, test } from "claude-code/testing";

// Nothing sits beneath the plugin in a test: each hook registered with `on`
// stands for the engine. A call on `$` is answered `{ value }`.

const SURFACES = ["terminal", "desktop"] as const;

const paneProps = (title: string) => ({
  title,
  isFocused: true,
  bodyColumns: 60,
  placement: "dock",
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
});

const LINK_PANE = {
  plugin: "linear-work-sync",
  component: "Pane",
  requestId: "linear-issue-linking-pane",
  props: paneProps("Link Linear Issue"),
} as const;

const UPDATE_PANE = {
  plugin: "linear-work-sync",
  component: "Pane",
  requestId: "linear-issue-update-pane",
  props: paneProps("Update Linear Issue"),
} as const;

const ISSUES = [
  { id: "iss-1", title: "Add Linear sync" },
  { id: "iss-2", title: "Write README" },
];

const ISSUE_DETAIL = {
  id: "iss-1",
  identifier: "LIN-1",
  title: "Add Linear sync",
  description: "Sync Claude Code sessions to Linear.",
  url: "https://linear.app/x/issue/LIN-1",
  state: { name: "In Progress", type: "started" },
  parent: null,
  comments: {
    nodes: [
      // Out of order on purpose: the prompt must list them oldest first.
      { id: "c2", body: "Second update", createdAt: "2026-11-20T10:00:00.000Z", user: { name: "A", isMe: true }, parent: null },
      { id: "c1", body: "First update", createdAt: "2026-11-10T10:00:00.000Z", user: { name: "A", isMe: true }, parent: null },
    ],
    pageInfo: { hasNextPage: false, endCursor: null },
  },
};

type Linear = "ok" | "unauthorized" | "empty" | "not-json";

// Stands in for the engine: session id, env, store, network, model, logs.
function engine(
  on: any,
  opts: { linear?: Linear; env?: Record<string, string>; store?: Record<string, unknown>; modelFails?: boolean } = {},
) {
  const env: Record<string, string | undefined> = { ...(opts.env ?? {}) };
  const logs: string[] = [];
  const closed: string[] = [];
  const requests: { auth?: string; body: any }[] = [];
  const prompts: { system?: string; prompt: string }[] = [];
  let linear: Linear = opts.linear ?? "ok";

  // The plugin's $.store, kept here so the test can read what it wrote.
  const store: Record<string, unknown> = { ...(opts.store ?? {}) };
  on("store.get", (_: any, e: any) => ({ value: store[e.key] }));
  on("store.set", (_: any, e: any) => {
    store[e.key] = e.value;
    return { value: undefined };
  });
  on("session.id", () => ({ value: "session-1" }));
  on("env.get", (_: any, e: any) => ({ value: env[e.name] }));
  on("env.set", (_: any, e: any) => {
    env[e.name] = e.value;
    return { value: {} };
  });
  on("ui.log", (_: any, e: any) => {
    logs.push(String(e.text));
    return { value: undefined };
  });
  on("ui.close", (_: any, e: any) => {
    closed.push(e.id);
    return { value: undefined };
  });
  on("agent.list", () => ({ value: [] }));
  on("session.messages", () => ({
    value: [
      { role: "user", text: "Add the sync command", toolUses: [] },
      { role: "assistant", text: "Added it and the tests pass", toolUses: [] },
    ],
  }));
  on("model.complete", (_: any, e: any) => {
    prompts.push({ system: e.system, prompt: e.prompt });
    if (opts.modelFails) {
      return { value: { isAnswered: false, reason: "api-error", status: 529, error: "overloaded_error", usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } };
    }
    return { value: { isAnswered: true, text: "**Summary:** Added sync.", usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } };
  });
  on("http.fetch", (_: any, e: any) => {
    const body = JSON.parse(e.init?.body ?? "{}");
    requests.push({ auth: e.init?.headers?.Authorization, body });
    const reply = (status: number, json: unknown) => ({
      value: { status, ok: status < 300, headers: {}, text: JSON.stringify(json) },
    });
    if (linear === "unauthorized" || !e.init?.headers?.Authorization || e.init.headers.Authorization === "undefined") {
      return reply(400, { errors: [{ message: "Authentication required, not authenticated" }] });
    }
    if (linear === "not-json") {
      return { value: { status: 502, ok: false, headers: {}, text: "<html>Bad gateway</html>" } };
    }
    if (String(body.query).includes("IssueContext")) {
      return reply(200, { data: { issue: ISSUE_DETAIL } });
    }
    return reply(200, { data: { issues: { nodes: linear === "empty" ? [] : ISSUES } } });
  });

  return {
    env,
    store,
    logs,
    closed,
    requests,
    prompts,
    setLinear: (next: Linear) => {
      linear = next;
    },
  };
}

test("the link pane opens before any key is entered", async ($, on) => {
  engine(on);
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...LINK_PANE, surface });
    expect(await ui.find({ key: "linear-api-key" })).toBeDefined();
    expect(await ui.find({ key: "test-api" })).toBeDefined();
    expect(await ui.find({ key: "linear-issue-selection" })).toBeUndefined();
    await ui.unmount();
  }
});

test("a working key lists issues, and a pick links this session without unlinking others", async ($, on) => {
  const fake = engine(on, { store: { sessionIssueMap: { "other-session": "iss-9" } } });
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...LINK_PANE, surface });
    await ui.input({ key: "linear-api-key", text: "lin_api_test" });
    expect(fake.env.LINEAR_API_KEY).toBe("lin_api_test");
    await ui.press({ key: "test-api" });

    const select = await ui.find({ key: "linear-issue-selection" });
    expect(select).toBeDefined();

    await ui.select({ key: "linear-issue-selection", value: "iss-2" });
    expect(fake.store.sessionIssueMap).toEqual({
      "other-session": "iss-9",
      "session-1": "iss-2",
    });
    expect(fake.closed).toContain("linear-issue-linking-pane");
    await ui.unmount();
  }
});

test("a rejected key keeps the pane open and says why", async ($, on) => {
  const fake = engine(on, { linear: "unauthorized" });
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...LINK_PANE, surface });
    await ui.input({ key: "linear-api-key", text: "lin_api_bad" });
    await ui.press({ key: "test-api" });
    expect(await ui.find({ key: "linear-issue-selection" })).toBeUndefined();
    expect(fake.logs.some((l) => /Authentication required/.test(l))).toBe(true);
    await ui.unmount();
  }
});

test("a workspace with no issues says so instead of failing", async ($, on) => {
  engine(on, { linear: "empty" });
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...LINK_PANE, surface });
    await ui.input({ key: "linear-api-key", text: "lin_api_test" });
    await ui.press({ key: "test-api" });
    expect(await ui.find({ text: /No issues found/ })).toBeDefined();
    await ui.unmount();
  }
});

test("a key that stops working after connecting shows the error, not a crash", async ($, on) => {
  const fake = engine(on);
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...LINK_PANE, surface });
    await ui.input({ key: "linear-api-key", text: "lin_api_test" });
    await ui.press({ key: "test-api" });
    fake.setLinear("unauthorized");
    // Entering the key again resets the connection and redraws.
    await ui.input({ key: "linear-api-key", text: "lin_api_revoked" });
    expect(await ui.find({ key: "linear-issue-selection" })).toBeUndefined();
    expect(await ui.find({ key: "test-api" })).toBeDefined();
    fake.setLinear("ok");
    await ui.unmount();
  }
});

test("the update pane asks for a link when the session has none", async ($, on) => {
  engine(on);
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...UPDATE_PANE, surface });
    expect(await ui.find({ text: /Run \/link-linear first/ })).toBeDefined();
    await ui.unmount();
  }
});

test("generating an update sends the issue, sorted updates and the session", async ($, on) => {
  const fake = engine(on, {
    env: { LINEAR_API_KEY: "lin_api_test" },
    store: { sessionIssueMap: { "session-1": "iss-1" } },
  });
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...UPDATE_PANE, surface });
    expect(await ui.find({ text: /No update generated yet/ })).toBeDefined();
    await ui.press({ key: "generate-update-from-history" });
    // The model's update, not the raw HTTP response, is what the pane shows.
    expect(await ui.find({ text: /Summary:\n\*\*Summary:\*\* Added sync\./ })).toBeDefined();
    await ui.press({ key: "clear-update-from-history" });
    expect(await ui.find({ text: /No update generated yet/ })).toBeDefined();
    await ui.unmount();
  }

  expect(fake.prompts.length).toBe(2);
  const { prompt, system } = fake.prompts[0]!;
  expect(system).toMatch(/Linear issue update/);
  expect(prompt).toContain("<title>Add Linear sync</title>");
  expect(prompt).toContain("Sync Claude Code sessions to Linear.");
  expect(prompt.indexOf("First update")).toBeLessThan(prompt.indexOf("Second update"));
  expect(prompt).toContain("<user>\nAdd the sync command\n</user>");
  expect(prompt).toMatch(/<session_date>\d{4}-\d{2}-\d{2}<\/session_date>/);
  // Joined lists, not Array#toString: no comma between entries.
  expect(prompt).not.toMatch(/<\/update>,|<\/user>,/);
  expect(fake.requests.at(-1)?.body.variables).toEqual({ id: "iss-1" });
});

test("a failed model call says why and leaves no update", async ($, on) => {
  const fake = engine(on, {
    env: { LINEAR_API_KEY: "lin_api_test" },
    store: { sessionIssueMap: { "session-1": "iss-1" } },
    modelFails: true,
  });
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...UPDATE_PANE, surface });
    await ui.press({ key: "generate-update-from-history" });
    expect(await ui.find({ text: /No update generated yet/ })).toBeDefined();
    await ui.unmount();
  }
  expect(fake.logs.some((l) => /Summary generation failed: api-error/.test(l))).toBe(true);
});

test("a non-JSON reply from Linear is reported, not thrown", async ($, on) => {
  const fake = engine(on, {
    linear: "not-json",
    env: { LINEAR_API_KEY: "lin_api_test" },
    store: { sessionIssueMap: { "session-1": "iss-1" } },
  });
  for (const surface of SURFACES) {
    const link = await $.ui.mount({ ...LINK_PANE, surface });
    await link.press({ key: "test-api" });
    expect(await link.find({ key: "linear-issue-selection" })).toBeUndefined();
    await link.unmount();

    const upd = await $.ui.mount({ ...UPDATE_PANE, surface });
    await upd.press({ key: "generate-update-from-history" });
    await upd.unmount();
  }
  expect(fake.logs.some((l) => /Linear connection failed: HTTP 502/.test(l))).toBe(true);
  expect(fake.logs.some((l) => /Could not load Linear issue iss-1: HTTP 502/.test(l))).toBe(true);
  expect(fake.prompts.length).toBe(0);
});

test("a summary an earlier version stored is declined", async ($, on) => {
  engine(on, { store: { sessionIssueMap: { "session-1": "iss-1" } } });
  // Before the shape tag, the summary atom held the raw HTTP response.
  on("state.get", () => ({
    value: { value: { status: 200, ok: true, headers: {}, text: "{}" }, version: 1 },
  }));
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...UPDATE_PANE, surface });
    expect(await ui.find({ text: /No update generated yet/ })).toBeDefined();
    await ui.unmount();
  }
});
