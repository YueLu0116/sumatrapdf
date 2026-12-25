// Windows: configure both API translation engines, then use the saved credentials after restart.
// The mock provider gets a fresh loopback port. Never use a real provider or API key.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ControlCommand, type ControlClient } from "./control.ts";
import { cmdId, pollUntil, ROOT, runStandalone, USE_NG, writeAppdata } from "./util.ts";
import { killAndWait, launchControlled, pressVKey, sendCommand, sendCommandSync } from "./win-automation.ts";
import {
  CB_SETCURSEL,
  CBN_SELCHANGE,
  enumChildWindows,
  findTopWindow,
  getClassName,
  getControlText,
  getParentWindow,
  isWindowEnabled,
  isWindowVisible,
  packCoords,
  postChar,
  postMessage,
  sendMessage,
  sendText,
  setProcessDpiAware,
  WM_COMMAND,
  WM_LBUTTONDOWN,
  WM_LBUTTONUP,
  WM_KEYDOWN,
  VK_RETURN,
} from "./winapi.ts";

async function control(client: ControlClient, text: string) {
  return (await pollUntil(
    async () => (await client.virtTree()).find((c) => (c.text === text || c.name === text) && isWindowEnabled(c.hwnd)),
    Boolean,
    {
      error: "Missing control: " + text,
    },
  ))!;
}

async function click(client: ControlClient, text: string) {
  const { hwnd, rect: r } = await control(client, text);
  const pt = packCoords(r.x + (r.dx >> 1), r.y + (r.dy >> 1));
  sendMessage(hwnd, WM_LBUTTONDOWN, 1, pt);
  // Opening the settings or confirming deletion runs a nested message loop.
  postMessage(hwnd, WM_LBUTTONUP, 0, pt);
}

function children(dlg: number, cls: string) {
  const list: number[] = [];
  enumChildWindows(dlg, (h) => {
    if (getParentWindow(h) === dlg && getClassName(h) === cls) list.push(h);
    return true;
  });
  return list;
}

function selectEngine(dlg: number, engine: string) {
  const combo = children(dlg, "ComboBox")[0]!;
  const count = Number(sendMessage(combo, 0x146, 0, 0)); // CB_GETCOUNT
  for (let i = 0; i < count; i++) {
    sendMessage(combo, CB_SETCURSEL, i, 0);
    if (getControlText(combo) !== engine) continue;
    sendMessage(dlg, WM_COMMAND, CBN_SELCHANGE << 16, combo);
    return;
  }
  throw new Error("Missing translation engine: " + engine);
}

export async function testit(): Promise<void> {
  if (process.platform !== "win32" || USE_NG) return;
  setProcessDpiAware();
  const secret = "test-key-" + crypto.randomUUID();
  const worker = new Worker(new URL("./custom-ai-server.ts", import.meta.url).href);
  const started = new Promise<number>((resolve) => (worker.onmessage = (e) => resolve(e.data.port)));
  worker.postMessage({ secret });
  const url = "http://127.0.0.1:" + (await started) + "/v1";
  const dir = writeAppdata("translation-settings", "SelectionToolbar = true\nTranslateToLang = Chinese (Simplified)");
  const path = join(dir, "SumatraPDF-settings.txt");
  const pdf = join(ROOT, "docs/test/zlib.3.pdf");
  const start = (profile = dir) =>
    launchControlled(["-appdata", profile, pdf], {
      saveSettings: true,
      env: { ...process.env, DEEPSEEK_API_KEY: "", CUSTOM_AI_API_KEY: "" },
    });
  const translate = (client: ControlClient) =>
    client.request(ControlCommand.TestSelectionTranslate, [4, "English", "Chinese (Simplified)", "hello"]);
  async function expectMissingCredential(settings: string, error: string) {
    const { proc, client } = await start(writeAppdata("translation-settings-missing", settings));
    try {
      const res = await translate(client);
      if (res[0] === 0 || !String(res[1]).includes("No Windows credential")) throw new Error(error);
    } finally {
      client.close();
      await killAndWait(proc);
    }
  }
  async function toggleKey(client: ControlClient, key: number, visible: boolean) {
    await click(client, "toggle-api-key");
    await pollUntil(
      () => Number(sendMessage(key, 0x00d2, 0, 0)), // EM_GETPASSWORDCHAR
      (mask) => (mask === 0) === visible,
      { error: "API key visibility did not change" },
    );
    if (visible && getControlText(key) !== secret) throw new Error("Wrong key revealed");
  }
  async function removeKey(client: ControlClient, pid: number, remaining: number) {
    const dlg = (await control(client, "Delete key")).hwnd;
    const key = children(dlg, "Edit").find((h) => sendMessage(h, 0x00d2, 0, 0))!; // EM_GETPASSWORDCHAR
    await toggleKey(client, key, true);
    await toggleKey(client, key, false);
    if (getControlText(key)) throw new Error("Saved key left in the hidden edit");
    await toggleKey(client, key, true);
    await click(client, "Delete key");
    const confirm = await pollUntil(() => findTopWindow(pid, "#32770"), Boolean);
    postMessage(confirm, WM_COMMAND, 6, 0); // IDYES
    await pollUntil(
      () => readFileSync(path, "utf8"),
      (s) => (s.match(/UseCredentialManager = true/g) ?? []).length === remaining,
    );
    if (getControlText(key) || !sendMessage(key, 0x00d2, 0, 0)) throw new Error("Key still visible after deletion");
  }
  try {
    const { proc, client, frame } = await start();
    try {
      await client.waitForRenderIdle();
      sendCommand(frame, cmdId("CmdOptions"));
      await click(client, "Translation...");
      const prefs = (await control(client, "Translate with")).hwnd;
      selectEngine(prefs, "DeepSeek");
      await click(client, "\u2699 Settings...");
      const ds = (await control(client, "Test connection")).hwnd;
      const [endpoint] = children(ds, "Edit");
      if (isWindowVisible(endpoint!) || getControlText(endpoint!) !== "https://api.deepseek.com")
        throw new Error("Expected collapsed DeepSeek endpoint");
      await click(client, "Cancel");
      await control(client, "Translate with");
      selectEngine(prefs, "Custom AI");
      await click(client, "\u2699 Settings...");
      const dlg = (await control(client, "Test connection")).hwnd;
      const [, base, key, model] = children(dlg, "Edit");
      if (!model || children(dlg, "ComboBox").length) throw new Error("Expected a model ID text field");
      if (!sendMessage(key!, 0x00d2, 0, 0)) throw new Error("Expected a masked API key field");
      sendText(base!, url);
      sendText(model, "fixture-model");
      if (getControlText(base!) !== url) throw new Error("Wrong test URL");
      sendText(key!, secret);
      await toggleKey(client, key!, true);
      await toggleKey(client, key!, false);
      await click(client, "Test connection");
      await control(client, "Connection successful.");
      if (readFileSync(path, "utf8").includes(url)) throw new Error("Test saved the draft");
      await click(client, "Save");
      await control(client, "Translate with");
      await click(client, "Save");
      await pollUntil(
        () => readFileSync(path, "utf8"),
        (s) => s.includes("UseCredentialManager = true") && s.includes("TranslateEngine = Custom AI"),
      );
    } finally {
      client.close();
      await killAndWait(proc);
    }
    const settings = readFileSync(path, "utf8");
    for (const p of [path, path + ".bak"]) {
      if (readFileSync(p, "utf8").includes(secret)) throw new Error("API key in settings");
    }
    await expectMissingCredential(settings.replace(url, url + "/changed"), "Key followed changed URL");
    const chat = await start();
    try {
      const { client, frame } = chat;
      await client.waitForRenderIdle();
      const res = await translate(client);
      if (res[0] !== 0 || !String(res[1]).includes("你好 world")) throw new Error("Saved credential failed");
      // Chat uses the same editor and credentials as translation.
      sendCommandSync(frame, cmdId("CmdAIChatWithCustomAPI"));
      const panel = (await control(client, "\u2699 Settings...")).hwnd;
      await control(client, "fixture-model");
      if (children(panel, "ComboBox").filter(isWindowVisible).length !== 1)
        throw new Error("Only the session selector should be visible for a single model");
      await click(client, "\u2699 Settings...");
      const chatSettings = (await control(client, "Test connection")).hwnd;
      const [name, baseURL, chatKey, chatModel] = children(chatSettings, "Edit");
      if (getControlText(baseURL!) !== url) throw new Error("Missing translation endpoint in chat");
      await toggleKey(client, chatKey!, true);
      await toggleKey(client, chatKey!, false);
      sendText(name!, "Local AI");
      sendText(chatModel!, "chat-model");
      await click(client, "Save");
      await control(client, "chat-model");
      await pollUntil(
        () => readFileSync(path, "utf8"),
        (s) => s.includes("Name = Local AI") && s.includes("TranslateEngine = Custom AI"),
      );
    } finally {
      chat.client.close();
      await killAndWait(chat.proc);
    }
    const reopened = await start();
    try {
      const { client, frame, proc } = reopened;
      await client.waitForRenderIdle();
      // Select a line, then change the selection to make the floating toolbar reappear.
      sendCommandSync(frame, cmdId("CmdSelectTextViaKeyboard"));
      await postChar(frame, "v");
      const openFromToolbar = async (vk: number) => {
        pressVKey(frame, vk);
        await pollUntil(
          () => client.request(ControlCommand.TestSelectionToolbar, []),
          (r) => String(r[1]).includes("visible=1"),
        );
        const res = await client.request(ControlCommand.TestSelectionToolbar, ["CmdTranslateSelection"]);
        if (res[0] !== 0) throw new Error("Failed to open Translate from the selection toolbar");
        return (await control(client, "Translate with")).hwnd;
      };
      const dlg = await openFromToolbar(0x23); // End
      const [source, result] = children(dlg, "Edit");
      const selection = getControlText(source!);
      await click(client, "\u2699 Settings...");
      const api = (await control(client, "Delete key")).hwnd;
      const [apiName, apiURL, savedKey, apiModel] = children(api, "Edit");
      if (getControlText(apiName!) !== "Local AI") throw new Error("Missing chat settings in translation");
      if (getControlText(apiModel!) !== "chat-model") throw new Error("Missing chat model in translation");
      sendText(apiModel!, "fixture-model");
      await toggleKey(client, savedKey!, true);
      sendMessage(api, 0x0006, 0, 0); // WM_ACTIVATE, WA_INACTIVE
      if (getControlText(savedKey!) || !sendMessage(savedKey!, 0x00d2, 0, 0))
        throw new Error("Key visible when inactive");
      await toggleKey(client, savedKey!, true);
      sendText(apiURL!, url + "/changed");
      if (getControlText(savedKey!)) throw new Error("Revealed key followed the URL");
      sendText(apiURL!, url);
      await toggleKey(client, savedKey!, true);
      await click(client, "Save");
      await control(client, "Translate with");
      if ((await translate(client))[0] !== 0) throw new Error("Saving after reveal changed the key");
      selectEngine(dlg, "DeepSeek");
      await click(client, "Translate");
      await control(client, "Advanced...");
      await click(client, "Cancel");
      await control(client, "Translate with");
      if (!selection || getControlText(source!) !== selection) throw new Error("Lost selection on cancel");
      await click(client, "Translate");
      const ds = (await control(client, "Advanced...")).hwnd;
      await click(client, "Advanced...");
      await control(client, "Hide");
      const [base, key] = children(ds, "Edit");
      if (!isWindowVisible(base!)) throw new Error("Missing advanced endpoint");
      sendText(base!, url);
      sendText(children(ds, "ComboBox")[0]!, "fixture-model");
      sendText(key!, secret);
      await click(client, "Save");
      await pollUntil(
        () => getControlText(result!),
        (s) => s.includes("你好 world"),
        { error: "Translation did not resume" },
      );
      await click(client, "Close");
      await pollUntil(() => isWindowEnabled(frame), Boolean);
      const next = await openFromToolbar(0x25); // Left
      if (getControlText(children(next, "ComboBox")[0]!) !== "DeepSeek") throw new Error("Lost translation engine");
      selectEngine(next, "Custom AI");
      await click(client, "\u2699 Settings...");
      await removeKey(client, proc.pid!, 1);
      await click(client, "Cancel");
      await control(client, "Translate with");
      selectEngine(next, "DeepSeek");
      await pollUntil(
        () => readFileSync(path, "utf8"),
        (s) => s.includes("TranslateEngine = DeepSeek"),
      );
    } finally {
      reopened.client.close();
      await killAndWait(reopened.proc);
    }
    // Chat can use the DeepSeek credential saved by translation, independently of Custom AI.
    const deepSeek = await start();
    try {
      const { client, frame } = deepSeek;
      await client.waitForRenderIdle();
      sendCommandSync(frame, cmdId("CmdAIChatWithDeepSeek"));
      const panel = (await control(client, "\u2699 Settings...")).hwnd;
      const input = children(panel, "Edit")[0]!;
      sendText(input, "deepseek chat test");
      sendMessage(input, WM_KEYDOWN, VK_RETURN, 0);
      await pollUntil(
        () =>
          new Promise<string>((resolve) => {
            worker.onmessage = (e) => resolve(e.data.lastPrompt);
            worker.postMessage("lastPrompt");
          }),
        (s) => s === "deepseek chat test",
        { error: "DeepSeek chat did not use the saved translation credential" },
      );
      await pollUntil(() => isWindowEnabled(input), Boolean);
      await pollUntil(
        () => readFileSync(path, "utf8"),
        (s) => s.includes("LastProvider = DeepSeek") && s.includes("TranslateEngine = DeepSeek"),
      );
    } finally {
      deepSeek.client.close();
      await killAndWait(deepSeek.proc);
    }
    const tip = await start();
    try {
      const { client, frame, proc } = tip;
      await client.waitForRenderIdle();
      await client.seedTextSelection(1);
      sendCommand(frame, cmdId("CmdTranslateSelectionTooltip"));
      // Both engines used the same URL. Deleting the Custom AI key must leave DeepSeek working.
      await pollUntil(
        () => client.request(ControlCommand.TestTranslateTip, ["state"]),
        (res) => String(res[1]).includes("你好 world"),
        { error: "DeepSeek tip failed after restart" },
      );
      sendCommandSync(frame, cmdId("CmdToggleAIChat"));
      await click(client, "\u2699 Settings...");
      await control(client, "Hide");
      await removeKey(client, proc.pid!, 0);
    } finally {
      tip.client.close();
      await killAndWait(tip.proc);
    }
    // The old profile still requests a credential. It must be gone from Windows too.
    await expectMissingCredential(settings, "Deleted credential still usable");
  } finally {
    worker.terminate();
  }
}

if (import.meta.main) await runStandalone(testit);
